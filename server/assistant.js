// "Ask PSM": a chat assistant for admins and the Ops team that answers from the app's own data.
// Each question is sent to the AI (ai.js: Claude, then OpenAI, then Mistral) together with a summary of the data:
// companies (month, status, ASE, openings, placed, relevance, rounds, RSA remarks), KPIs, internal and external
// placements, rejected-student guidance, recent day updates, task counts, the question bank, and documents admins upload.
// Student names, IDs and contact details are never sent: only counts, companies, roles and remarks.
import zlib from 'node:zlib';
import { all, get, run, getSettings } from './db.js';
import { companyFacts, kpiReport } from './kpis.js';
import * as P from './pipeline.js';
import { bankSummary } from './questionBank.js';
import { generate } from './ai.js';
import { sheetContext } from './sheetData.js';

const clip = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const DOC_CHARS = 60_000; // all uploaded documents together
const monthName = (m) => { const [y, mo] = m.split('-'); return `${P.MONTHS[+mo - 1]} ${y}`; };

// ---------- the data summary ----------
let cache = { at: 0, text: '' };
export function dataSummary() {
  if (Date.now() - cache.at < 60_000) return cache.text;
  const s = getSettings();
  const today = P.isoDay(0);
  const out = [];
  const add = (title, lines) => { if (lines.length) out.push(`## ${title}`, ...lines, ''); };

  const companies = all(`SELECT c.id, c.name, c.status, c.req_month, c.data_json, c.is_active, c.in_sheet,
      (SELECT group_concat(u.name, ', ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS ase
    FROM companies c WHERE c.in_sheet = 1 ORDER BY c.req_month DESC, c.name`);
  const facts = companies.map((c) => ({ c, f: companyFacts(c, s), d: JSON.parse(c.data_json || '{}') }));

  // overview per sheet month
  const months = [...new Set(facts.map((x) => x.f.month).filter(Boolean))].sort().reverse();
  add('Companies per sheet month (the month tab a company is in)', months.map((m) => {
    const l = facts.filter((x) => x.f.month === m);
    const by = {}; l.forEach((x) => { by[x.f.std || 'No status'] = (by[x.f.std || 'No status'] || 0) + 1; });
    const sum = (k) => l.reduce((n, x) => n + x.f[k], 0);
    return `- ${monthName(m)}: ${l.length} companies (${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')}); openings ${sum('openings')}, applied ${sum('applied')}, placed ${sum('placed')}; relevant ${l.filter((x) => x.f.relevance === 'Relevant').length}, irrelevant ${l.filter((x) => x.f.relevance === 'Irrelevant').length}, relevance not marked ${l.filter((x) => !x.f.relevance).length}; exclusively for INT OFF ${l.filter((x) => x.f.exclusive).length}`;
  }));

  // KPIs month by month
  if (months.length) {
    const r = kpiReport({ from: months[months.length - 1], to: today.slice(0, 7) > months[0] ? today.slice(0, 7) : months[0], detail: false });
    add('Monthly KPIs (internal placements by confirmation month; KPI 2-4 by sheet month)', r.perMonth.map((k) =>
      `- ${monthName(k.month)}: KPI 1 placements (internal) ${k.placements}; external placements ${k.external ?? 'not uploaded'}; positions with process conducted ${k.positions} (${k.processCompanies} closed companies); KPI 2 % positions closed ${k.kpi2 ?? '-'}% (${k.placedClosed}/${k.positions}); KPI 3 % hired companies ${k.kpi3 ?? '-'}% (${k.hiredCompanies}/${k.kpi3Base}); KPI 4 profiles to hired ${k.kpi4 ?? '-'}% (${k.placedFromProfiles}/${k.profiles}); projection internal ${k.projection?.internal ?? '-'}, external ${k.projection?.external ?? '-'}`));
  }

  // external placements (no student names)
  const ext = all('SELECT month, source, company, role, ctc, ptype, batch FROM external_placements');
  if (ext.length) {
    const byMonth = {};
    ext.forEach((x) => { byMonth[x.month] ||= {}; byMonth[x.month][x.source] = (byMonth[x.month][x.source] || 0) + 1; });
    add(`External placements (placed-students list, ${ext.length} students in total)`, [
      ...Object.keys(byMonth).sort().reverse().map((m) => `- ${monthName(m)}: ${Object.values(byMonth[m]).reduce((a, b) => a + b, 0)} (${Object.entries(byMonth[m]).map(([k, v]) => `${k} ${v}`).join(', ')})`),
      `- By placement type: ${Object.entries(ext.reduce((o, x) => { const k = x.ptype || 'Not given'; o[k] = (o[k] || 0) + 1; return o; }, {})).map(([k, v]) => `${k} ${v}`).join(', ')}`,
      `- Companies (students): ${Object.entries(ext.reduce((o, x) => { const k = x.company || 'Not given'; o[k] = (o[k] || 0) + 1; return o; }, {})).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('; ')}`,
      `- Roles and CTC as entered: ${ext.filter((x) => x.role || x.ctc).map((x) => `${clip(x.company, 30)}: ${clip(x.role, 40) || '-'} ${x.ctc ? `(${clip(x.ctc, 20)})` : ''}`).join('; ')}`,
    ]);
  }

  // rejected students and guidance (counts and guidance text, no names)
  const rej = all(`SELECT r.company_id, r.round, r.status, r.guidance FROM rejected_students r`);
  const rejBy = new Map();
  rej.forEach((x) => { const l = rejBy.get(x.company_id) || []; l.push(x); rejBy.set(x.company_id, l); });

  // one line per company
  add('Companies (one per line)', facts.map(({ c, f, d }) => {
    const rounds = P.roundsOf(d).filter((x) => x.name).map((x) => `${clip(x.name, 25)}${x.date ? ` ${x.date}` : ''} [${x.status || '-'}] appeared ${x.appeared ?? '-'}, cleared ${x.cleared ?? '-'}, rejected ${x.rejected ?? '-'}`);
    const rr = rejBy.get(c.id) || [];
    const parts = [
      `- ${c.name} | sheet month ${f.month ? monthName(f.month) : '-'} | status ${f.std || c.status || 'none'}${c.is_active ? '' : ' (inactive)'} | ASE ${c.ase || 'none'}`,
      `role ${clip(d['Job Role'], 50) || '-'} | package ${clip(d['Package(LPA)'], 25) || '-'} | openings ${f.openings} | applied ${f.applied} | profiles shared ${f.profiles} | placed ${f.placed}`,
      `relevance ${f.relevance || 'not marked'}${f.exclusive ? ' | exclusively for INT OFF' : ''}${f.confirmedOn ? ` | confirmed ${f.confirmedOn}` : ''}`,
      rounds.length ? `rounds: ${rounds.join('; ')}` : 'rounds: none entered',
      d[s.col_rsa] ? `RSA remarks: ${clip(d[s.col_rsa], 400)}` : 'RSA remarks: none',
      rr.length ? `rejected students recorded ${rr.length} (${['Pending', 'Guided', 'Not reachable'].map((st) => `${st} ${rr.filter((x) => x.status === st).length}`).join(', ')}); rounds: ${[...new Set(rr.map((x) => x.round).filter(Boolean))].join(', ') || '-'}; guidance: ${rr.filter((x) => x.guidance).slice(0, 5).map((x) => clip(x.guidance, 160)).join(' / ') || '-'}` : '',
    ];
    return parts.filter(Boolean).join(' | ');
  }));

  // round types where students drop
  const types = {};
  facts.forEach(({ f }) => Object.entries(f.types).forEach(([t, v]) => { types[t] ||= { appeared: 0, cleared: 0, rejected: 0, companies: 0 }; types[t].appeared += v.appeared; types[t].cleared += v.cleared; types[t].rejected += v.rejected; types[t].companies++; }));
  add('Round types across all companies (students)', Object.entries(types).sort((a, b) => b[1].rejected - a[1].rejected).map(([t, v]) => `- ${t}: ${v.companies} companies, appeared ${v.appeared}, cleared ${v.cleared}, rejected ${v.rejected}`));

  // recent day updates
  const since = P.isoDay(-45);
  add('Day updates in the last 45 days (newest first)', all(`SELECT date, company_name, round, text FROM day_updates WHERE date >= ? ORDER BY date DESC, id DESC LIMIT 150`, since)
    .map((u) => `- ${u.date} ${u.company_name}${u.round ? ` (${clip(u.round, 25)})` : ''}: ${clip(u.text, 220)}`));

  // tasks per ASE
  add('Open tasks per person', all(`SELECT u.name, u.role, SUM(t.status = 'open') AS open,
      SUM(t.status = 'open' AND t.due_at IS NOT NULL AND t.due_at < ?) AS overdue,
      SUM(t.status = 'approved' AND t.completed_at >= ?) AS done30
    FROM users u JOIN task_assignees a ON a.user_id = u.id JOIN tasks t ON t.id = a.task_id
    WHERE u.active = 1 GROUP BY u.id ORDER BY open DESC`, new Date().toISOString(), new Date(Date.now() - 30 * 864e5).toISOString())
    .map((x) => `- ${x.name} (${x.role === 'employee' ? 'ASE' : x.role}): open ${x.open}, overdue ${x.overdue}, completed in the last 30 days ${x.done30}`));

  // question bank: what companies ask
  const skills = all(`SELECT COALESCE(NULLIF(skill, ''), 'Other') AS skill, COUNT(DISTINCT q_key) AS n FROM bank_questions GROUP BY 1 ORDER BY n DESC LIMIT 15`);
  if (skills.length) {
    const topics = all(`SELECT COALESCE(NULLIF(skill, ''), 'Other') AS skill, topic, COUNT(DISTINCT q_key) AS n FROM bank_questions WHERE topic <> '' GROUP BY 1, 2 ORDER BY n DESC LIMIT 40`);
    const perCompany = facts.map(({ c }) => { const b = bankSummary(c.name); return b ? `${c.name}: ${b.questions} questions from ${b.interviews || '?'} interviews; skills ${b.skills.slice(0, 5).map((x) => `${x.skill} ${x.n}`).join(', ')}` : null; }).filter(Boolean);
    add('Question bank (questions companies asked in earlier interviews)', [
      `- Questions by skill: ${skills.map((x) => `${x.skill} ${x.n}`).join(', ')}`,
      `- Most asked topics: ${topics.map((x) => `${x.skill} / ${clip(x.topic, 40)} ${x.n}`).join('; ')}`,
      ...perCompany.map((l) => `- ${l}`),
    ]);
  }

  // documents uploaded for the assistant
  let room = DOC_CHARS;
  const docs = all('SELECT title, text, created_at FROM assistant_docs ORDER BY created_at DESC').map((x) => {
    const t = x.text.slice(0, Math.max(0, room)); room -= t.length;
    return t ? `### ${x.title} (uploaded ${x.created_at.slice(0, 10)})\n${t}` : null;
  }).filter(Boolean);
  if (docs.length) out.push('## Documents uploaded by admins', ...docs, '');

  cache = { at: Date.now(), text: out.join('\n') };
  return cache.text;
}
export const forgetSummary = () => { cache = { at: 0, text: '' }; };

const SYSTEM = (today) => `You are "Ask PSM", the assistant of NxtWave's Placement Success Management (PSM) team. Admins and the Ops team ask you about companies, placements and KPIs.
Today is ${today}.

Answer only from the DATA below: first the app's summary (KPIs computed by the app, company facts, placed-students totals, rounds, notes, uploaded documents), then the TRACKER SHEET itself: an index of every tab and its columns, followed by the tabs and rows that match the question (tab-separated; each block says how many of the tab's rows are shown). If the rows you need are not shown, say which tab holds them and ask the admin to name that tab in the question. Use the app summary for KPI numbers and counts (it applies the team's counting rules); use the sheet tabs for details, reasons, remarks, history and anything the summary does not cover. Say which tab a detail comes from when it helps. Do not invent companies, numbers or reasons. When the data does not answer the question, say so plainly and say what would need to be filled in or uploaded (for example: RSA remarks missing for these companies, round numbers not entered, the placed-students list not uploaded).

Terms:
- ASE: the team member who owns a company. Ops / admin: the PSM team.
- Sheet month: the month tab a company is in. A closed company (Hired & Closed / Rejected & Closed) belongs to the month of its confirmation date.
- Internal placements = KPI 1: students placed through tracker companies, counted in the month of the company's confirmation date. External placements: students placed outside the tracker (off campus, college placements, opportunities shared by NxtWave), from the placed-students list. Total = internal + external.
- KPI 2 % positions closed = placements of Hired & Closed / Rejected & Closed companies / their openings. KPI 3 % hired companies = companies with at least one hire / companies Hired & Closed, Rejected & Closed, In progress or Hold. KPI 4 profiles to hired % = placements / profiles shared.
- Relevant / irrelevant: whether the position suits our students. Exclusively for INT OFF: the company hires only from us.
- RSA remarks: the PSM team's short note on how students did and why they were rejected. Rounds: appeared / cleared / rejected per round.

How to answer:
- Lead with the direct answer, then the supporting numbers. Name companies and months.
- For "why" questions (for example why students are rejected), look at the round where most students drop, the RSA remarks, the guidance given to rejected students and the day updates; group the reasons and count how often each comes up; end with 2-4 practical suggestions.
- Keep it short and plain. Use "-" bullets, and a small markdown table only when comparing months or companies. No emojis.
- Never mention student names or IDs (they are removed from the data; write [masked] values as "a student").

DATA
`;

/** One answer. history: [{ role: 'user' | 'assistant', content }] of this conversation. */
export async function ask(question, history = []) {
  const q = String(question || '').trim().slice(0, 2000);
  if (!q) throw Object.assign(new Error('Type a question'), { status: 400 });
  const past = (Array.isArray(history) ? history : []).slice(-8)
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'Admin'}: ${clip(m.content, 1500)}`).join('\n\n');
  const user = past ? `Conversation so far:\n${past}\n\nNew question: ${q}` : q;
  const lastAsked = [...(Array.isArray(history) ? history : [])].reverse().find((m) => m.role !== 'assistant')?.content || '';
  const sheet = await sheetContext(`${q} ${String(lastAsked).slice(0, 300)}`);
  const sheetPart = sheet.text ? `

## TRACKER SHEET (read ${new Date(sheet.at).toISOString().slice(0, 16).replace('T', ' ')} UTC)
${sheet.text}` : `

(The tracker sheet could not be read: ${sheet.error || 'not connected'}. Answer from the summary above.)`;
  const r = await generate({ system: SYSTEM(P.isoDay(0)) + dataSummary() + sheetPart, user, maxTokens: 1800, effort: 'low', temperature: 0.2 });
  return { answer: r.text.trim(), provider: r.provider, model: r.model, sheetTabs: sheet.sent?.length || 0, sheetError: sheet.text ? null : sheet.error };
}

// ---------- documents uploaded for the assistant ----------
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The text of a .docx file (word/document.xml inside the zip), without any library. */
function docxText(buf) {
  // find the file in the zip's central directory
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a .docx file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === 'word/document.xml') {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      const xml = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
      return xml.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')
        .replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => XML_ENTITIES[e]).replace(/\n{3,}/g, '\n\n').trim();
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('no text found in the .docx file');
}

export async function docText(name, buf) {
  const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (['txt', 'md', 'csv', 'json', 'tsv'].includes(ext)) return buf.toString('utf8').replace(/^\uFEFF/, '');
  if (ext === 'docx') return docxText(buf);
  if (ext === 'xlsx') {
    const { readSheet } = await import('read-excel-file/node');
    const rows = await readSheet(buf);
    return rows.map((r) => r.map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? '')).join('\t')).join('\n');
  }
  throw Object.assign(new Error('Upload a .txt, .csv, .md, .docx or .xlsx file (PDF: save it as Word or text first).'), { status: 400 });
}

export const listDocs = () => all(`SELECT d.id, d.title, d.chars, d.created_at, u.name AS uploaded_by_name FROM assistant_docs d
  LEFT JOIN users u ON u.id = d.uploaded_by ORDER BY d.created_at DESC`);
export function addDoc(title, text, by) {
  const t = String(text || '').replace(/\r/g, '').trim();
  if (!t) throw Object.assign(new Error('The file has no text'), { status: 400 });
  run('INSERT INTO assistant_docs(title, text, chars, uploaded_by) VALUES (?,?,?,?)', title.slice(0, 200), t.slice(0, 200_000), Math.min(t.length, 200_000), by);
  forgetSummary();
}
export function removeDoc(id) { run('DELETE FROM assistant_docs WHERE id = ?', id); forgetSummary(); }
export const docRoom = () => ({ used: get('SELECT COALESCE(SUM(MIN(chars, 200000)), 0) AS n FROM assistant_docs').n, limit: DOC_CHARS });
