// Question bank: every interview question asked by companies before, from the drill-down sheet
// (one row per question: company, role, round, date, question, primary skill, topic, ...).
// Only the columns below are read; candidate details in that sheet (name, phone, resume, recordings) never are.
import { all, get, run, tx, nowIso, getSettings, setSetting } from './db.js';
import { sheetsApi, quoteTab, a1, serviceAccountClient } from './google.js';
import { compactName, parseSheetDate } from './pipeline.js';

const COLS = {
  company: ['companyname', 'company'],
  question: ['question', 'questions', 'questionasked'],
  roundDate: ['interviewrounddate', 'interviewdate'],
  entryDate: ['dateofentry', 'date'],
  job: ['jobid'],
  role: ['role', 'jobrole'],
  stack: ['techstack', 'techstacks'],
  round: ['roundcategory', 'round', 'interviewround'],
  drill: ['drilldownlink', 'drilldown', 'drilldowns'],
  qtype: ['questiontype'],
  domain: ['domain'],
  skill: ['primaryskill', 'skill'],
  topic: ['topic'],
  subtopic: ['subtopic'],
  difficulty: ['difficultylevel', 'difficulty'],
};
const flat = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const CHUNK = 15000;

const pad = (n) => String(n).padStart(2, '0');
function isoDate(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = parseSheetDate(s);
  return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : '';
}

// ---------- reading the sheet ----------
const sheetIdOf = (url) => String(url || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/)?.[1] || null;

async function readTab(id, tab) {
  const head = (await sheetsApi(id, `/values/${encodeURIComponent(`${quoteTab(tab.title)}!1:1`)}`)).values?.[0] || [];
  const header = head.map(flat);
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))]));
  if (col.company < 0 || col.question < 0) return null; // not a question tab
  const wanted = Object.entries(col).filter(([, i]) => i >= 0);
  const rows = [];
  for (let start = 2; start <= tab.rows; start += CHUNK) {
    const end = Math.min(start + CHUNK - 1, tab.rows);
    const ranges = wanted.map(([, i]) => `ranges=${encodeURIComponent(`${quoteTab(tab.title)}!${a1(i, start)}:${a1(i, end)}`)}`).join('&');
    const data = await sheetsApi(id, `/values:batchGet?majorDimension=COLUMNS&valueRenderOption=FORMATTED_VALUE&${ranges}`);
    const columns = Object.fromEntries(wanted.map(([k], j) => [k, data.valueRanges?.[j]?.values?.[0] || []]));
    for (let r = 0; r <= end - start; r++) {
      const v = (k) => String(columns[k]?.[r] ?? '').trim();
      const company = v('company'), question = v('question');
      if (!company || !question || question.length < 4) continue;
      rows.push({
        company, question, date: isoDate(v('roundDate')) || isoDate(v('entryDate')), job: v('job'), role: v('role'), stack: v('stack'),
        round: v('round'), drill: /^https?:\/\//i.test(v('drill')) ? v('drill') : '', qtype: v('qtype'), domain: v('domain'),
        skill: v('skill'), topic: v('topic'), subtopic: v('subtopic'), difficulty: v('difficulty'), tab: tab.title,
      });
    }
  }
  return rows;
}

let running = null;
/** Read the whole question sheet (Settings → Question bank) and replace the stored copy. */
export function syncQuestionBank() {
  if (!running) running = doSync().finally(() => (running = null));
  return running;
}

/**
 * Sheet-data mode (Vercel): each new copy of the server starts with an empty question bank. Fill it from the question sheet
 * in the background, without recording a new sync time.
 */
let lastFill = 0;
export function ensureQuestionBank() {
  if (running || Date.now() - lastFill < 10 * 60_000 || get('SELECT 1 AS x FROM bank_questions LIMIT 1') || !getSettings().questions_sheet) return null;
  lastFill = Date.now();
  running = doSync(true).finally(() => (running = null));
  return running;
}

async function doSync(quiet = false) {
  const link = getSettings().questions_sheet;
  const id = sheetIdOf(link);
  const status = { at: nowIso() };
  try {
    if (!id) throw new Error('No question sheet set');
    if (!(await serviceAccountClient())) throw new Error('Needs the Google service account (the sheet must be shared with it as Viewer)');
    const meta = await sheetsApi(id, '?fields=sheets.properties(sheetId,title,gridProperties.rowCount)');
    const tabs = meta.sheets.map((s) => ({ title: s.properties.title, rows: s.properties.gridProperties?.rowCount || 0 }));
    const rows = [];
    let usedTabs = 0;
    for (const t of tabs) {
      const r = await readTab(id, t);
      if (r) { rows.push(...r); usedTabs++; }
    }
    if (!usedTabs) throw new Error('No tab with "Company Name" and "Question" columns');
    tx(() => {
      // only the rows that are new or gone: the sheet has 65,000 and nearly all stay the same from day to day
      const cols = 'company, name_key, question, q_key, date, job_id, role, tech_stack, round, drill_link, qtype, domain, skill, topic, subtopic, difficulty, tab';
      const names = cols.split(', '), keyOf = (v) => JSON.stringify(v.map((x) => (x == null ? null : String(x))));
      const stored = new Map(); // content -> ids
      for (const q of all(`SELECT id, ${cols} FROM bank_questions ORDER BY id DESC`)) { const k = keyOf(names.map((n) => q[n])); stored.set(k, [...(stored.get(k) || []), q.id]); }
      const add = [];
      for (const x of rows) {
        const v = [x.company, compactName(x.company), x.question, flat(x.question).slice(0, 200), x.date, x.job, x.role, x.stack, x.round, x.drill, x.qtype, x.domain, x.skill, x.topic, x.subtopic, x.difficulty, x.tab];
        if (!stored.get(keyOf(v))?.pop()) add.push(v);
      }
      const gone = [...stored.values()].flat();
      for (let i = 0; i < gone.length; i += 500) run(`DELETE FROM bank_questions WHERE id IN (${gone.slice(i, i + 500).join(',')})`);
      for (let i = 0; i < add.length; i += 100) {
        const part = add.slice(i, i + 100);
        run(`INSERT INTO bank_questions(${cols}) VALUES ${part.map(() => `(${names.map(() => '?').join(',')})`).join(',')}`, ...part.flat());
      }
      status.changed = { added: add.length, removed: gone.length };
    });
    companiesCache = null;
    Object.assign(status, { ok: true, questions: rows.length, companies: get('SELECT COUNT(DISTINCT name_key) AS n FROM bank_questions').n, tabs: usedTabs });
  } catch (e) {
    Object.assign(status, { ok: false, error: e.message.slice(0, 300) });
    if (/permission|403|not have access/i.test(e.message)) status.error = 'No access: share the question sheet with the service account as Viewer.';
  }
  if (quiet) { if (!status.ok) console.error('[questions]', status.error); return status; }
  setSetting('_questions_status', JSON.stringify(status));
  if (status.ok) setSetting('_questions_synced_at', status.at);
  return status;
}

/** Daily refresh, called by the scheduler. */
export async function refreshQuestionBankIfDue() {
  const s = getSettings();
  if (!s.questions_sheet) return null;
  const last = s._questions_synced_at ? Date.parse(s._questions_synced_at) : 0;
  const lastTry = s._questions_status ? Date.parse(JSON.parse(s._questions_status).at || 0) : 0;
  if (Date.now() - last < 24 * 3600_000 || Date.now() - lastTry < 3600_000) return null; // failed runs retry hourly
  return syncQuestionBank();
}

export const bankStatus = () => {
  const s = getSettings();
  return { sheet: s.questions_sheet || '', ...(s._questions_status ? JSON.parse(s._questions_status) : {}), stored: get('SELECT COUNT(*) AS n FROM bank_questions').n };
};

// ---------- matching companies ----------
let companiesCache = null;
function bankCompanies() {
  companiesCache ||= all('SELECT name_key AS key, MIN(company) AS name, COUNT(*) AS n FROM bank_questions GROUP BY name_key');
  return companiesCache;
}
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
/** Same rules as pipeline.sameCompany (exact, prefix of 5+ letters, one typo in 6+ letters), on precomputed keys. */
function keyMatches(x, y) {
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 5 && long.startsWith(short)) return true;
  return short.length >= 6 && long.length - short.length <= 1 && editDistance(x, y) <= 1;
}
/** Bank companies matching a company name: [{ key, name, n }]. */
export function matchBank(name) {
  const k = compactName(name);
  return bankCompanies().filter((c) => keyMatches(c.key, k));
}

/** Short summary for the company page: how many questions, interviews, skills, dates. */
export function bankSummary(name) {
  const matches = matchBank(name);
  if (!matches.length) return null;
  const keys = matches.map((m) => m.key);
  const ph = keys.map(() => '?').join(',');
  const one = get(`SELECT COUNT(DISTINCT q_key) AS questions, COUNT(DISTINCT NULLIF(job_id, '')) AS interviews, MIN(NULLIF(date, '')) AS first, MAX(NULLIF(date, '')) AS last
                   FROM bank_questions WHERE name_key IN (${ph})`, ...keys);
  const skills = all(`SELECT COALESCE(NULLIF(skill, ''), 'Other') AS skill, COUNT(DISTINCT q_key) AS n FROM bank_questions WHERE name_key IN (${ph}) GROUP BY 1 ORDER BY n DESC`, ...keys);
  const roles = all(`SELECT role, COUNT(*) AS n FROM bank_questions WHERE name_key IN (${ph}) AND role <> '' GROUP BY role ORDER BY n DESC LIMIT 5`, ...keys).map((r) => r.role);
  const links = all(`SELECT DISTINCT drill_link FROM bank_questions WHERE name_key IN (${ph}) AND drill_link <> '' LIMIT 10`, ...keys).map((r) => r.drill_link);
  return { names: matches.map((m) => m.name), ...one, skills, roles, links };
}

/**
 * All distinct questions of a company (newest first), each with its skill, topic and round.
 * `skill` is the sheet's Primary Skill, used to group the reference document by tech stack.
 */
export function bankQuestions(name) {
  const keys = matchBank(name).map((m) => m.key);
  if (!keys.length) return [];
  const rows = all(`SELECT question, q_key, date, role, tech_stack, round, drill_link, qtype, domain, skill, topic, subtopic, difficulty
                    FROM bank_questions WHERE name_key IN (${keys.map(() => '?').join(',')}) ORDER BY date DESC, id`, ...keys);
  const seen = new Map();
  for (const r of rows) {
    const prev = seen.get(r.q_key);
    if (prev) { prev.times++; continue; }
    seen.set(r.q_key, { question: r.question, date: r.date, role: r.role, techStack: r.tech_stack, round: r.round, link: r.drill_link, type: r.qtype, domain: r.domain, skill: r.skill || 'Other', topic: r.topic, subtopic: r.subtopic, difficulty: r.difficulty, times: 1 });
  }
  return [...seen.values()];
}

/** Names (of the given companies) that have questions in the bank: Set of company ids. */
export function idsWithBank(companies) {
  if (!get('SELECT 1 FROM bank_questions LIMIT 1')) return new Set();
  return new Set(companies.filter((c) => matchBank(c.name).length).map((c) => c.id));
}
