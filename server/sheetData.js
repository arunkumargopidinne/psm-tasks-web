// The tracker spreadsheet as plain text for "Ask PSM": every tab, every column, read straight from Google Sheets
// (read-only). Student identity is taken out before anything leaves the server: name / ID / phone / email columns
// are dropped, the Placements tab (one row per placed student) is skipped, and phone numbers, emails and
// student IDs left in other cells are masked.
import { getSettings } from './db.js';
import { hasServiceAccount, sheetsApi, quoteTab } from './google.js';

const CACHE_MS = 5 * 60 * 1000;
const BUDGET = 70_000;      // sheet characters per question (the OpenAI account allows 60k tokens a minute)
const CELL_MAX = 600;
const SKIP_TABS = /^placements$/i; // the app's own copy of the placed-students list: already summarised elsewhere
// a header cell that is exactly a person or a contact detail ("R1 Name" or "Company Name" are kept)
const PRIVATE_COL = /^(student[\s_]*|candidate[\s_]*)?(names?|user[\s_]*names?|student[\s_]*names?|id|student[\s_]*id|user[\s_]*id|program[\s_]*uid|uid|candidate[\s_]*uid|resume|candidate[\s_]*resume|mobile([\s_]*(no|number))?|contact([\s_]*(no|number))?|phone([\s_]*(no|number))?|e-?mail([\s_]*id)?|parents?.*|address)$/i;

let cache = null; // { at, text, tabs, error }

const clean = (v) => String(v ?? '').replace(/\r/g, '').replace(/\s*\n\s*/g, ' / ').replace(/\t/g, ' ').trim();
function mask(s) {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/(\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/g, '[phone]')
    .replace(/\b(NW|nw)\d{5,}\b/g, '[student id]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b\d{10,}\b/g, '[number]');
}

/** One tab as tab-separated lines, without empty rows/columns and without personal columns. */
function tabText(title, rows) {
  rows = rows.map((r) => r.map(clean)).filter((r) => r.some(Boolean));
  if (!rows.length) return { title, head: [], rows: [], size: 0, dropped: [] };
  const width = Math.max(...rows.map((r) => r.length));
  // the header is the first row that has at least two filled cells (some tabs start with a title row)
  const h = Math.max(0, rows.findIndex((r) => r.filter(Boolean).length >= 2));
  const headerOf = (c) => [rows[h]?.[c], rows[h + 1]?.[c]].filter(Boolean).join(' ');
  const keep = [], dropped = [];
  for (let c = 0; c < width; c++) {
    const head = rows[h]?.[c] || '';
    // the header may span the first rows (section titles above column names): any of them naming a person drops the column
    if ([0, 1, 2].some((k) => PRIVATE_COL.test((rows[h + k]?.[c] || '').trim()))) { dropped.push(head || rows[h + 1]?.[c] || ''); continue; }
    if (!rows.some((r) => r[c])) continue;
    if (PRIVATE_COL.test(head.trim())) { dropped.push(head); continue; }
    // a column without a header whose values look like people's names next to IDs is left out too
    if (!head && !headerOf(c)) {
      const vals = rows.slice(h + 1).map((r) => r[c]).filter(Boolean);
      const namey = vals.filter((v) => /^[A-Z][a-z]+(\s[A-Z][a-z.]*){0,3}$/.test(v)).length;
      if (vals.length >= 5 && namey / vals.length > 0.7) { dropped.push('(names)'); continue; }
    }
    keep.push(c);
  }
  const lines = rows.map((r) => keep.map((c) => mask((r[c] || '').slice(0, CELL_MAX))).join('\t').replace(/\t+$/, ''))
    .filter((l) => l.replace(/\t/g, '').trim());
  const head = lines.slice(0, h + 1), body = lines.slice(h + 1);
  return { title, head, rows: body, size: lines.join('\n').length, dropped };
}

async function load() {
  const id = getSettings().spreadsheet_id;
  if (!id || !hasServiceAccount()) return { at: Date.now(), parts: [], tabs: [], error: 'The tracker sheet is not connected.' };
  const meta = await sheetsApi(id, '?fields=sheets.properties(title,hidden)');
  const titles = meta.sheets.map((s) => s.properties.title).filter((t) => !SKIP_TABS.test(t.trim()));
  const q = titles.map((t) => `ranges=${encodeURIComponent(quoteTab(t))}`).join('&');
  const r = await sheetsApi(id, `/values:batchGet?${q}&majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
  const parts = (r.valueRanges || []).map((vr, i) => tabText(titles[i], vr.values || [])).filter((p) => p.rows.length || p.head.length);
  return { at: Date.now(), parts, tabs: parts.map((p) => p.title), error: null };
}

/** The tracker, parsed, refreshed at most every 5 minutes. Never throws: on failure the last good copy is used. */
export async function trackerText() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  try { cache = await load(); } catch (e) {
    console.warn('[assistant] sheet read failed:', e.message);
    cache = cache?.parts?.length ? { ...cache, at: Date.now() - CACHE_MS + 60_000 } : { at: Date.now(), parts: [], tabs: [], error: `Could not read the sheet: ${e.message}` };
  }
  return cache;
}
// ---------- picking what a question needs ----------
const STOP = new Set('the and for are was were what which who whom how many much why when where with from that this these those there their them they have has had give show tell list all any each per month months company companies student students sheet tab tabs about into than then also does did not only most more less some please can could would should our your its is be of in on to by as at it an or a me my we us total number count'.split(' '));
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const wordsOf = (x) => [...new Set(norm(x).split(' ').filter((w) => w.length >= 3 && !STOP.has(w)))];
const block = (p, rows) => `### Tab: ${p.title} (${rows.length} of ${p.rows.length} rows)\n${[...p.head, ...rows].join('\n')}`;

/**
 * The sheet rows a question needs, within BUDGET characters: an index of every tab (name, size, columns), whole tabs the
 * question names ("Company-wise RCA", "November"), then the rows that share the most words with the question
 * (company names, round names, "rejection", "gap"...). A broad question with no matches gets the newest month tabs.
 */
export async function sheetContext(question) {
  const t = await trackerText();
  if (!t.parts?.length) return { text: '', tabs: [], at: t.at, error: t.error || 'not connected' };
  const qn = ` ${norm(question)} `, words = wordsOf(question);
  let room = BUDGET;
  const out = [], used = new Set();
  const index = t.parts.map((p) => `- ${p.title}: ${p.rows.length} rows; columns: ${(p.head[p.head.length - 1] || '').split('\t').filter(Boolean).join(', ').slice(0, 260)}`).join('\n');
  room -= index.length;
  const put = (p, rows) => { const b = block(p, rows); if (b.length > room) return false; out.push(b); room -= b.length; used.add(p.title); return true; };
  const fit = (p, rows) => { while (rows.length && !put(p, rows)) rows = rows.slice(0, Math.floor(rows.length * 0.7)); };
  // 1. tabs named in the question (whole tab, or as much as fits)
  const named = t.parts.filter((p) => { const n = norm(p.title); return n.length >= 3 && qn.includes(` ${n} `); });
  for (const p of named) fit(p, p.rows);
  // 2. best matching rows from the other tabs
  if (words.length) {
    const scored = [];
    for (const p of t.parts) if (!used.has(p.title)) p.rows.forEach((row, i) => { const rn = ` ${norm(row)} `; const sc = words.reduce((n, w) => n + (rn.includes(` ${w}`) ? 1 : 0), 0); if (sc) scored.push({ p, i, sc }); });
    scored.sort((a, b) => b.sc - a.sc);
    const byTab = new Map();
    let est = 0;
    for (const x of scored) { const len = x.p.rows[x.i].length + 1; if (est + len > room * 0.9) break; est += len; if (!byTab.has(x.p)) byTab.set(x.p, []); byTab.get(x.p).push(x.i); }
    for (const [p, idx] of byTab) fit(p, idx.sort((a, b) => a - b).map((i) => p.rows[i]));
  }
  // 3. nothing matched: the newest month tabs
  if (!out.length) {
    const months = t.parts.filter((p) => MONTHS.includes(norm(p.title))).sort((a, b) => MONTHS.indexOf(norm(b.title)) - MONTHS.indexOf(norm(a.title)));
    for (const p of months.slice(0, 2)) fit(p, p.rows);
  }
  return { text: `Tabs in the sheet:\n${index}\n\n${out.join('\n\n')}`, tabs: t.tabs, sent: [...used], at: t.at, error: null };
}
export const forgetTracker = () => { cache = null; };
// for tests
export { tabText as _tabText };
