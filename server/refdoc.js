// Reference documents: from the questions a company asked before, a Notion page with one section per technology
// (HTML, CSS, JavaScript, React, ...), each holding one toggle per topic with a short reference explanation.
// Ported from the reference tool (ReferencesDoc: extract-topics → generate-content → create-notion-toggles), with
// one change: topics are picked per technology from that technology's questions, so sections never mix.
import { CLOUD, later } from './cloud.js';
import { get, run, nowIso } from './db.js';
import { generate } from './ai.js';
import { createNotionPage, heading2, paragraph, bullet, divider, toggle, markdownBlocks } from './notionDoc.js';
import { notify } from './notify.js';

// ---------- prompts (ReferencesDoc/src/lib/prompts.ts) ----------
const EXTRACT_TOPICS_SYSTEM =
  'You are an experienced interview expert. Based on the interview questions below, which were asked to students for ONE technology, ' +
  'identify the key topics of THAT technology that were actually asked. Then add closely related fundamental to intermediate topics of the same ' +
  'technology that are commonly asked in similar technical interviews. ' +
  'Every topic must belong to the given technology only: never include topics of other technologies, even if a question mentions them. ' +
  "Prioritise topics actually asked in real technical interviews, including classic recurring questions, common 'X vs Y' comparisons, and practical " +
  'scenario or troubleshooting topics. Keep topic names only, no explanations. Return strict JSON only.';

function extractTopicsPrompt({ company, tech, roles, questions, count }) {
  return (
    `Company: ${company || 'Not specified'}\n` +
    `Technology: ${tech}\n` +
    (roles ? `Role(s): ${roles}\n` : '') +
    '\n' +
    (questions.length
      ? `Interview questions asked for ${tech}:\n${questions.map((q) => `- ${q}`).join('\n')}\n\n`
      : `No questions were recorded for ${tech}; pick the ${tech} topics most commonly asked in interviews for this role.\n\n`) +
    'Task:\n' +
    `1) Extract the ${tech} topics clearly asked or strongly implied by the questions ("asked").\n` +
    `2) Add related fundamental / intermediate ${tech} topics commonly asked in interviews ("additional").\n` +
    '3) Avoid duplicates and near-duplicate phrasings of the same concept.\n' +
    `4) Return exactly ${count} topics in total, asked topics first.\n\n` +
    'Return STRICT JSON only:\n' +
    '{ "topics": [ { "title": "Specific Topic Title", "section": "asked" | "additional", "level": "basic" | "intermediate" } ] }\n\n' +
    'No markdown. No explanation text.'
  );
}

const GENERATE_CONTENT_SYSTEM = `Create a comprehensive reference document that addresses the provided topics. For each question, provide a detailed and thorough explanation of the solution, ensuring clarity and comprehensiveness in the response. Organize the document in a structured format, using clear headings and concise summaries to facilitate easy navigation and understanding. Include step-by-step explanations and support them with relevant examples or illustrations where applicable. Maintain a formal tone throughout the document.

STRICT RULES — never break these:
- DO NOT GENERATE ant thing after code snippet or after key points section.
- DO NOT write a conclusion or summary at the end
- DO NOT add any "In an interview, say/mention, In an interview, say" section
- DO NOT use emoji anywhere
- DO NOT write the literal words "Bold Label" — always use the real label name
- DO NOT add subheadings like "Explanation", "Key Points", "Summary", "Overview", "How It Works", "When to Use", "Trade-offs"
- DO NOT use filler phrases like "This is important", "In conclusion", "To summarize", "Understanding X is crucial"
- DO NOT pad content — keep it short and scannable
- Use **bold** only for bullet label names
- Return pure Markdown only`;

const contentBatchPrompt = (titles, tech) => (
  `Generate the quick-reference section for EACH of the following ${titles.length} topics:\n\n` +
  `${titles.map((t) => `## ${t}`).join('\n')}\n\n` +
  `Tech context: ${tech}. Explain each topic as it applies to ${tech}.\n\n` +
  'Follow the system prompt structure exactly for every topic.\n' +
  `Cover ALL ${titles.length} topics — do not skip, merge, or reorder any.\n` +
  'Start each section with its exact "## " heading as written above.\n' +
  'Return only Markdown. No preamble, no closing summary.'
).trim();

// ---------- markdown helpers (ReferencesDoc/app/api/generate-content/route.ts) ----------
function normalizeMarkdown(input) {
  let t = String(input || '').replace(/\r\n/g, '\n').trim();
  if (/^```(?:markdown|md|text)?\s*\n/i.test(t) && /\n```$/.test(t)) t = t.replace(/^```(?:markdown|md|text)?\s*\n/i, '').replace(/\n```$/, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}
const comparable = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Split a multi-topic answer into per-topic bodies keyed by folded title. "## " inside code blocks is ignored. */
function splitSections(markdown) {
  const sections = new Map();
  let title = '', lines = [], inCode = false;
  const flush = () => { if (title) sections.set(comparable(title), lines.join('\n').trim()); };
  for (const line of normalizeMarkdown(markdown).split('\n')) {
    if (/^\s*```/.test(line)) { inCode = !inCode; lines.push(line); continue; }
    const h = inCode ? null : line.match(/^##\s+(.+)$/);
    if (h) { flush(); title = h[1].trim(); lines = []; continue; }
    if (title) lines.push(line);
  }
  flush();
  return sections;
}
/** Topic body for a toggle: headings inside it are pushed below the topic level (#### and deeper). */
function topicBody(body) {
  let inCode = false;
  return body.split('\n').map((line) => {
    if (/^\s*```/.test(line)) { inCode = !inCode; return line; }
    const h = !inCode && line.match(/^(#{1,6})\s+(.*)$/);
    return h ? `${'#'.repeat(Math.min(6, Math.max(4, h[1].length + 1)))} ${h[2]}` : line;
  }).join('\n').trim();
}

function parseTopicsJson(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  if (start > 0) s = s.slice(start);
  s = s.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1');
  const attempt = (x) => { try { return JSON.parse(x); } catch { return null; } };
  let obj = attempt(s);
  if (!obj) { // truncated output: close what is open
    let t = s.replace(/,\s*$/, '').replace(/"[^"]*$/, '').replace(/:\s*$/, '').replace(/,\s*$/, '');
    let braces = 0, brackets = 0, inStr = false, esc = false;
    for (const ch of t) {
      if (esc) { esc = false; continue; }
      if (ch === '\\' && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') braces++; else if (ch === '}') braces--; else if (ch === '[') brackets++; else if (ch === ']') brackets--;
    }
    t += ']'.repeat(Math.max(0, brackets)) + '}'.repeat(Math.max(0, braces));
    obj = attempt(t);
  }
  const list = Array.isArray(obj?.topics) ? obj.topics : Array.isArray(obj) ? obj : [];
  return list.map((x) => ({ title: String(x?.title ?? x ?? '').trim(), section: x?.section === 'additional' ? 'additional' : 'asked' })).filter((x) => x.title && x.title.length < 160);
}

async function runLimited(tasks, limit) {
  const out = new Array(tasks.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); }
  }));
  return out;
}

// ---------- grouping questions by technology ----------
// Sheet "Primary Skill" values that are not a technology: listed as questions in the document, no topic write-ups.
const NON_TECH = /^(general|other|career background|behavio(u)?ral|candidate (profile|background)|project experience|projects?|hr|hr\/general|soft skills?|communication|culture fit|quantitative aptitude|aptitude|logical reasoning|verbal ability|puzzles?)$/i;
const RENAME = { 'language agnostic': 'Programming Fundamentals' };
export const techName = (skill) => RENAME[String(skill || '').trim().toLowerCase()] || String(skill || '').trim() || 'Other';
export const isTech = (skill) => !NON_TECH.test(techName(skill));

const MAX_TECHS = 12, TOTAL_TOPICS = 50, BATCH = 7, CONCURRENCY = 3;

/** Topic count per technology: about 50 in total, shared by number of questions, 3 to 15 each. */
function topicCounts(groups) {
  const total = groups.reduce((n, g) => n + g.questions.length, 0) || 1;
  return groups.map((g) => (g.questions.length ? Math.min(15, Math.max(3, Math.round((TOTAL_TOPICS * g.questions.length) / total))) : 6));
}

// ---------- jobs ----------
const setJob = (id, fields) => {
  const keys = Object.keys(fields);
  run(`UPDATE refdoc_jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => fields[k]), id);
};
export const jobOf = (id) => {
  const j = get('SELECT * FROM refdoc_jobs WHERE id = ?', id);
  return j && { ...j, techs: JSON.parse(j.techs || '[]') };
};
export const latestJob = (companyId) => {
  if (CLOUD && get("SELECT 1 AS x FROM refdoc_jobs WHERE company_id = ? AND status = 'running'", companyId)) stopDeadJobs();
  const j = get('SELECT id FROM refdoc_jobs WHERE company_id = ? ORDER BY id DESC LIMIT 1', companyId);
  return j ? jobOf(j.id) : null;
};
// a server restart stops running jobs. On Vercel other copies of the server may be working on one: only those older than the
// longest time a function may run (5 minutes) have stopped.
export const stopDeadJobs = () => run(
  "UPDATE refdoc_jobs SET status = 'failed', error = 'Stopped: the server restarted. Generate again.', finished_at = ? WHERE status = 'running' AND created_at < ?",
  nowIso(), CLOUD ? new Date(Date.now() - 6 * 60_000).toISOString() : '9999'
);
if (!CLOUD || get("SELECT 1 AS x FROM refdoc_jobs WHERE status = 'running'")) stopDeadJobs();

/**
 * Start generating a reference document. `questions`: [{ question, skill }] chosen in the app; `extraTechs`: technologies to cover
 * even without questions (e.g. from the company's tech stack). Returns the job id; the work continues in the background.
 */
export function startRefDoc({ company, questions, extraTechs = [], roles = '', byUserId, onDone }) {
  const running = get("SELECT id FROM refdoc_jobs WHERE company_id = ? AND status = 'running'", company.id);
  if (running) return running.id;
  const id = Number(run('INSERT INTO refdoc_jobs(company_id, company_name, step, questions, created_by) VALUES (?,?,?,?,?)',
    company.id, company.name, 'Grouping questions by technology', questions.length, byUserId).lastInsertRowid);
  later(build(id, { company, questions, extraTechs, roles }).then(async (url) => {
    await onDone?.(url).catch((e) => console.warn('[refdoc] after-save', e.message));
  }).catch((e) => {
    console.warn('[refdoc] failed', e.message);
    setJob(id, { status: 'failed', error: e.message.slice(0, 500), finished_at: nowIso() });
  }));
  return id;
}

async function build(id, { company, questions, extraTechs, roles }) {
  const used = new Set();
  const ai = async (args) => { const r = await generate(args); used.add(`${r.provider} ${r.model}`); return r.text; };

  // 1. group by technology
  const byTech = new Map();
  const nonTech = new Map();
  for (const q of questions) {
    const t = techName(q.skill);
    const target = isTech(q.skill) ? byTech : nonTech;
    if (!target.has(t)) target.set(t, []);
    target.get(t).push(q.question);
  }
  for (const t of extraTechs.map((x) => String(x).trim()).filter(Boolean)) {
    const existing = [...byTech.keys()].find((k) => k.toLowerCase() === t.toLowerCase());
    if (!existing) byTech.set(t, []);
  }
  let groups = [...byTech.entries()].map(([tech, qs]) => ({ tech, questions: qs })).sort((a, b) => b.questions.length - a.questions.length);
  if (groups.length > MAX_TECHS) {
    const rest = groups.slice(MAX_TECHS - 1);
    groups = [...groups.slice(0, MAX_TECHS - 1), { tech: 'Other technical topics', questions: rest.flatMap((g) => g.questions) }];
  }
  if (!groups.length) throw new Error('No technical questions or technologies to write about. Add a technology in "Also cover".');
  setJob(id, { techs: JSON.stringify(groups.map((g) => g.tech)), step: 'Picking topics for each technology', progress: 5 });

  // 2. topics per technology
  const counts = topicCounts(groups);
  let done = 0;
  const topicLists = await runLimited(groups.map((g, i) => async () => {
    const text = await ai({ system: EXTRACT_TOPICS_SYSTEM, user: extractTopicsPrompt({ company: company.name, tech: g.tech, roles, questions: g.questions, count: counts[i] }), maxTokens: 3000, effort: 'medium', temperature: 0 });
    done++;
    setJob(id, { progress: 5 + Math.round((25 * done) / groups.length), step: `Picked topics for ${done} of ${groups.length} technologies` });
    return parseTopicsJson(text);
  }), CONCURRENCY);
  const seen = new Set();
  groups.forEach((g, i) => {
    g.topics = topicLists[i].map((t) => t.title).filter((t) => { const k = comparable(t); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, counts[i] + 2);
  });
  const totalTopics = groups.reduce((n, g) => n + g.topics.length, 0);
  if (!totalTopics) throw new Error('The AI returned no topics. Try again.');

  // 3. reference content, a batch of topics per call, one technology at a time
  let written = 0;
  for (const g of groups) {
    setJob(id, { step: `Writing ${g.tech} (${written} of ${totalTopics} topics done)` });
    const batches = [];
    for (let i = 0; i < g.topics.length; i += BATCH) batches.push(g.topics.slice(i, i + BATCH));
    const sections = new Map();
    const fill = async (titles) => {
      const text = await ai({ system: GENERATE_CONTENT_SYSTEM, user: contentBatchPrompt(titles, g.tech), maxTokens: Math.min(900 * titles.length, 8000), effort: 'medium', temperature: 0.3 });
      const parts = splitSections(text);
      for (const t of titles) { const body = parts.get(comparable(t)); if (body !== undefined) sections.set(t, body); }
    };
    await runLimited(batches.map((b) => async () => {
      await fill(b);
      written += b.length;
      setJob(id, { progress: 30 + Math.round((55 * written) / totalTopics), step: `Writing ${g.tech} (${written} of ${totalTopics} topics done)` });
    }), CONCURRENCY);
    const missing = g.topics.filter((t) => !sections.has(t));
    if (missing.length) await fill(missing).catch((e) => console.warn('[refdoc] repair pass', e.message)); // one call for the gaps
    g.sections = g.topics.filter((t) => sections.has(t)).map((t) => ({ title: t, body: topicBody(sections.get(t)) }));
  }

  // 4. Notion page
  setJob(id, { step: 'Creating the Notion page', progress: 88 });
  const dates = questions.map((q) => q.date).filter(Boolean).sort();
  const blocks = [
    paragraph(`Prepared for ${company.name} from ${questions.length} question${questions.length === 1 ? '' : 's'} asked in previous interviews${dates.length ? ` (${dates[0]} to ${dates.at(-1)})` : ''}. One section per technology; open a topic for its explanation.`),
    heading2('Questions asked before'),
  ];
  const questionGroups = [...groups.filter((g) => g.questions.length).map((g) => [g.tech, g.questions]), ...nonTech.entries()];
  for (const [tech, qs] of questionGroups) {
    for (let i = 0; i < qs.length; i += 95) {
      const part = qs.length > 95 ? ` (${i + 1}-${Math.min(i + 95, qs.length)})` : '';
      blocks.push(toggle(`${tech}: ${qs.length} question${qs.length === 1 ? '' : 's'}${part}`, qs.slice(i, i + 95).map(bullet)));
    }
  }
  blocks.push(divider());
  for (const g of groups) {
    if (!g.sections.length) continue;
    blocks.push(heading2(g.tech));
    for (const s of g.sections) blocks.push(toggle(s.title, markdownBlocks(s.body)));
  }
  const page = await createNotionPage(`${company.name} Reference Document`, blocks);
  setJob(id, {
    status: 'done', progress: 100, step: 'Done', notion_url: page.url, finished_at: nowIso(),
    techs: JSON.stringify(groups.filter((g) => g.sections.length).map((g) => `${g.tech} (${g.sections.length})`)),
    provider: [...used].join(', ').slice(0, 200),
  });
  return page.url;
}

/** After a document is ready: tell the person who asked and the company's ASE(s). */
export async function announceRefDoc(company, url, byUserId, ownerIds) {
  await notify([...new Set([byUserId, ...ownerIds])].filter(Boolean), {
    type: 'approved', title: `Reference document ready: ${company.name}`,
    body: `Generated in Notion from the questions asked before, one section per technology.\n${url}`,
    url: `/companies/${company.id}`, email: true,
  });
}
