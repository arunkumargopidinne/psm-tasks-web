// Day updates: one line per company per day about how its rounds went ("TR happened, 2 appeared, 1 cleared").
// Written by ASEs (and Ops / admin) in the app, and also read from the tracker's "Day_updates" tab (Date | Company | Round | Update),
// so admins see everything in one list. Saving round numbers in the app adds an update automatically.
// Between 4 and 6 pm (Settings) every ASE is reminded about their running companies that have no update yet that day.
import crypto from 'node:crypto';
import { all, get, run, nowIso, getSettings } from './db.js';
import { sheetsApi, quoteTab } from './google.js';
import { canWriteSheet } from './sheetWriter.js';
import { fetchTab } from './sheets.js';
import { notify } from './notify.js';
import { isoDay, canonicalStatus, findCompany, compactName, MONTHS } from './pipeline.js';

/** Companies that need a day update while their process runs. */
export const NEEDS_UPDATE = ['Started', 'In progress', 'Process done'];

const hashOf = (date, company, round, text) =>
  crypto.createHash('sha1').update([date, compactName(company), String(round || '').trim().toLowerCase(), String(text || '').trim().replace(/\s+/g, ' ').toLowerCase()].join('|')).digest('hex');
/** '2026-12-10' → '10 Dec' (the format used in the Day_updates tab). */
const sheetDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)}`;

/** '10 Dec', '10-Dec-2026', '10/12/2026', '2026-12-10' → ISO date. A date without a year is in the last 12 months. */
export function parseUpdateDate(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,})[a-z]*[\s,-]*(\d{4})?$/);
  if (!m) return null;
  const mon = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[2].slice(0, 3).toLowerCase()));
  if (mon < 0) return null;
  const today = isoDay(0);
  let year = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
  let iso = `${year}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (!m[3] && iso > isoDay(7)) iso = `${year - 1}${iso.slice(4)}`;
  return iso;
}

/** Save one update. Returns the row (or the existing one when the same text was already saved). */
export function addDayUpdate({ companyId = null, company, date, round = '', text, by = null, source = 'app', sheetWritten = 0 }) {
  const t = String(text || '').trim();
  if (!t) throw Object.assign(new Error('Write the update'), { status: 400 });
  const hash = hashOf(date, company, round, t);
  const existing = get('SELECT * FROM day_updates WHERE hash = ?', hash);
  if (existing) return existing;
  const r = run('INSERT INTO day_updates(company_id, company_name, date, round, text, source, created_by, hash, sheet_written) VALUES (?,?,?,?,?,?,?,?,?)',
    companyId, company, date, String(round || '').trim(), t.slice(0, 2000), source, by, hash, sheetWritten);
  return get('SELECT * FROM day_updates WHERE id = ?', r.lastInsertRowid);
}

/** Write app updates that are not in the sheet yet (append to the Day_updates tab). */
export async function flushDayUpdates() {
  if (!canWriteSheet()) return 0;
  const rows = all("SELECT * FROM day_updates WHERE source = 'app' AND sheet_written = 0 ORDER BY id LIMIT 200");
  if (!rows.length) return 0;
  const s = getSettings();
  await sheetsApi(s.spreadsheet_id, `/values/${encodeURIComponent(`${quoteTab(s.day_update_tab)}!A:D`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST', data: { values: rows.map((r) => [sheetDate(r.date), r.company_name, r.round, r.text]) },
  });
  run(`UPDATE day_updates SET sheet_written = 1 WHERE id IN (${rows.map(() => '?').join(',')})`, ...rows.map((r) => r.id));
  return rows.length;
}

/** Read the Day_updates tab: rows typed straight into the sheet show in the app too. */
export async function readSheetDayUpdates() {
  const s = getSettings();
  if (!s.spreadsheet_id || !s.day_update_tab) return 0;
  const rows = await fetchTab(s.spreadsheet_id, s.day_update_tab);
  const hi = rows.findIndex((r) => r.some((c) => /^company/i.test(String(c).trim())));
  if (hi < 0) return 0;
  const head = rows[hi].map((c) => String(c).trim().toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const [cDate, cCo, cRound, cText] = [col(/^date/), col(/^company/), col(/^round/), col(/^update|remark/)];
  if (cDate < 0 || cText < 0) return 0; // not the day-updates tab
  const companies = all('SELECT id, name, req_month FROM companies');
  let added = 0;
  for (const r of rows.slice(hi + 1)) {
    const date = parseUpdateDate(r[cDate]), name = String(r[cCo] ?? '').trim(), text = String(r[cText] ?? '').trim();
    if (!date || !name || !text) continue;
    const month = date.slice(0, 7);
    const match = findCompany(companies.filter((c) => c.req_month <= month), name) || findCompany(companies, name);
    const before = get('SELECT COUNT(*) AS n FROM day_updates').n;
    addDayUpdate({ companyId: match?.id ?? null, company: match?.name || name, date, round: cRound >= 0 ? r[cRound] : '', text, source: 'sheet', sheetWritten: 1 });
    added += get('SELECT COUNT(*) AS n FROM day_updates').n - before;
  }
  return added;
}

/** "Technical Round 1: 6 appeared, 3 cleared (Completed)" for every round whose numbers or status changed. */
export function roundChangesText(before, after) {
  const lines = [];
  for (const r of after) {
    const old = before.find((x) => x.n === r.n);
    const same = old && old.name === r.name && (old.estimated ? null : old.appeared) === (r.estimated ? null : r.appeared) && old.cleared === r.cleared && old.status === r.status;
    if (same || (!r.happened && !old?.happened)) continue;
    const nums = [!r.estimated && r.appeared != null && `${r.appeared} appeared`, r.cleared != null && `${r.cleared} cleared`, r.rejected != null && `${r.rejected} rejected`].filter(Boolean).join(', ');
    lines.push({ round: r.name, date: r.date || '', text: `${r.name}${r.status ? ` (${r.status})` : ''}${nums ? `: ${nums}` : ''}` });
  }
  return lines;
}

/** List for the app. Filters: from / to (ISO dates), companyId, userId (their companies only). */
export function listDayUpdates({ from, to, companyId, userId, limit = 500 } = {}) {
  const where = ['1 = 1'], p = [];
  if (from) { where.push('d.date >= ?'); p.push(from); }
  if (to) { where.push('d.date <= ?'); p.push(to); }
  if (companyId) { where.push('d.company_id = ?'); p.push(companyId); }
  if (userId) { where.push('EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = d.company_id AND o.user_id = ?)'); p.push(userId); }
  return all(`SELECT d.id, d.company_id, d.company_name, d.date, d.round, d.text, d.source, d.created_at, u.name AS by_name,
                (SELECT group_concat(x.name, ', ') FROM company_owners o JOIN users x ON x.id = o.user_id WHERE o.company_id = d.company_id) AS ase
              FROM day_updates d LEFT JOIN users u ON u.id = d.created_by
              WHERE ${where.join(' AND ')} ORDER BY d.date DESC, d.id DESC LIMIT ?`, ...p, limit);
}

/** Running companies with no update on `date`, by ASE: Map(userId → [{ id, name }]). */
export function missingUpdates(date, userId = null) {
  const rows = all(`SELECT c.id, c.name, c.status, o.user_id FROM companies c JOIN company_owners o ON o.company_id = c.id
                    WHERE c.in_sheet = 1 AND c.is_active = 1 ${userId ? 'AND o.user_id = ?' : ''}
                      AND NOT EXISTS (SELECT 1 FROM day_updates d WHERE d.company_id = c.id AND d.date = ?)`, ...(userId ? [userId, date] : [date]));
  const out = new Map();
  for (const r of rows) {
    if (!NEEDS_UPDATE.includes(canonicalStatus(r.status))) continue;
    out.set(r.user_id, [...(out.get(r.user_id) || []), { id: r.id, name: r.name }]);
  }
  return out;
}

const hourNow = (tz) => Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(new Date()));

/** Called every minute: at each reminder hour (default 16, 17, 18), remind ASEs whose running companies have no update today. */
export async function runDayUpdateReminders() {
  const s = getSettings();
  const hours = String(s.day_update_hours || '').split(',').map((x) => Number(x.trim())).filter((h) => h >= 0 && h < 24);
  const h = hourNow(s.timezone);
  if (!hours.includes(h)) return 0;
  const today = isoDay(0), key = `dayupd-${today}-${h}`;
  if (get('SELECT 1 FROM interview_alerts WHERE key = ?', key)) return 0;
  run('INSERT OR IGNORE INTO interview_alerts(key, sent_at) VALUES (?, ?)', key, nowIso());
  const last = h === Math.max(...hours);
  let n = 0;
  for (const [uid, list] of missingUpdates(today)) {
    await notify([uid], {
      type: 'day-update',
      title: `${last ? 'Last reminder: ' : ''}Day update needed for ${list.length} compan${list.length === 1 ? 'y' : 'ies'}`,
      body: `Add today's round updates (who appeared, cleared, what is next):\n${list.slice(0, 8).map((c) => `- ${c.name}`).join('\n')}${list.length > 8 ? `\n+${list.length - 8} more` : ''}`,
      url: '/updates?add=1',
    });
    n++;
  }
  return n;
}
