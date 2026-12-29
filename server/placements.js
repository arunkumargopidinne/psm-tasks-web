// External placements: students placed outside the companies in the tracker (off campus, college placements, opportunities
// shared by NxtWave). Admin / Ops upload the "All Placed Students" CSV export; each upload replaces the list.
// Only what the placement reports need is kept (ID, name, batch, company, role, CTC, dates). Phone numbers, parents'
// numbers and addresses in the export are not stored.
import { all, get, run, tx, nowIso, setSetting, getSettings } from './db.js';
import { parseCsv } from './sheets.js';
import { MONTHS } from './pipeline.js';

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

/** "External Placed - Off Campus" -> "Off campus". */
export function sourceOf(raw) {
  const s = clean(raw).replace(/^external\s*placed\s*-?\s*/i, '');
  if (/nxtwave/i.test(s)) return 'NxtWave opportunity';
  if (/off\s*campus/i.test(s)) return 'Off campus';
  if (/college/i.test(s)) return 'College placement';
  return s || 'Other';
}

/** "12/12/2026 15:35:37" -> { y: 2026, m: 12 } */
function dmy(v) {
  const m = clean(v).match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
  return m ? { y: +m[3], m: +m[2] } : null;
}

/**
 * Month of the placement, 'YYYY-MM'. Placed Date is typed by hand: "12/12/2026", "05/2026", "November", "15 October".
 * A month without a year takes the year it was added in (the year before, if that month is later than the month added).
 * Without a usable Placed Date, the month it was added is used.
 */
export function placementMonth(placed, added) {
  const p = clean(placed), a = dmy(added);
  let m = p.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if (m) return { month: `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(m[2])}`, from: 'placed' };
  m = p.match(/^(\d{1,2})[\/.-](\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { month: `${m[2]}-${pad(m[1])}`, from: 'placed' };
  const name = p.match(/([A-Za-z]{3,})/);
  const idx = name ? MONTHS.findIndex((x) => x.toLowerCase().startsWith(name[1].slice(0, 3).toLowerCase())) : -1;
  if (idx >= 0 && a) return { month: `${idx + 1 > a.m ? a.y - 1 : a.y}-${pad(idx + 1)}`, from: 'placed' };
  return a ? { month: `${a.y}-${pad(a.m)}`, from: 'added' } : { month: null, from: null };
}

/** CTC as lakhs per year when it is a yearly figure ("4", "3 LPA", "3 - 5.2" -> 3); monthly stipends ("18K") -> null. */
export function lpaOf(v) {
  const s = clean(v).toLowerCase();
  if (!s || /month|k\b|\dk|stipend|unpaid|^na$/.test(s)) return null;
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null;
}

/** Replace the list with the rows of an "All Placed Students" CSV. */
export function importPlacements(text, userId) {
  const rows = parseCsv(String(text || '').replace(/^\uFEFF/, ''));
  const hi = rows.findIndex((r) => r.some((c) => /^id\s*-\s*student name$/i.test(clean(c))));
  if (hi < 0) throw Object.assign(new Error('This is not the placed-students export: the column "ID - Student Name" was not found.'), { status: 400 });
  const head = rows[hi].map((c) => clean(c).toLowerCase());
  const col = (...names) => { for (const n of names) { const i = head.indexOf(n.toLowerCase()); if (i >= 0) return i; } return -1; };
  const c = {
    who: col('ID - Student Name'), batch: col('Batch Details'), status: col('Placed Status'), through: col('Placed Through'),
    org: col('Placed Organisation'), ext: col('External Placed Organisation'), date: col('Placed Date'), role: col('Job Role'),
    ctc: col('CTC(LPA)', 'CTC'), type: col('Placement Type'), centre: col('Centre Name'), added: col('Added Time'), uid: col('Program UID'),
  };
  if (c.through < 0) throw Object.assign(new Error('The column "Placed Through" was not found.'), { status: 400 });
  const at = (r, i) => (i >= 0 ? clean(r[i]) : '');
  const out = [], skipped = { notExternal: 0, noName: 0, noMonth: 0 };
  for (const r of rows.slice(hi + 1)) {
    const who = at(r, c.who);
    if (!who) { if (r.some((x) => clean(x))) skipped.noName++; continue; }
    const through = at(r, c.through);
    if (!/external/i.test(through)) { skipped.notExternal++; continue; }
    const m = who.match(/^\s*([A-Za-z0-9]+)\s*-\s*(.+)$/);
    const { month, from } = placementMonth(at(r, c.date), at(r, c.added));
    if (!month) { skipped.noMonth++; continue; }
    out.push({
      uid: at(r, c.uid) || null, code: m ? m[1] : '', name: m ? clean(m[2]) : who, batch: at(r, c.batch), status: at(r, c.status),
      source: sourceOf(through), company: at(r, c.ext) || at(r, c.org), role: at(r, c.role), ctc: at(r, c.ctc), lpa: lpaOf(at(r, c.ctc)),
      ptype: at(r, c.type), centre: at(r, c.centre), placed_raw: at(r, c.date), month, month_from: from, added_at: at(r, c.added),
    });
  }
  if (!out.length) throw Object.assign(new Error('No external placements found in this file.'), { status: 400 });
  tx(() => {
    run('DELETE FROM external_placements');
    for (const x of out) {
      run(`INSERT INTO external_placements(uid, code, name, batch, status, source, company, role, ctc, lpa, ptype, centre, placed_raw, month, month_from, added_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        x.uid, x.code, x.name, x.batch, x.status, x.source, x.company, x.role, x.ctc, x.lpa, x.ptype, x.centre, x.placed_raw, x.month, x.month_from, x.added_at);
    }
    setSetting('_placements_import', JSON.stringify({ at: nowIso(), by: userId, rows: out.length, skipped }));
  });
  return { imported: out.length, skipped, fromAdded: out.filter((x) => x.month_from === 'added').length };
}

export const lastImport = () => {
  const v = getSettings()._placements_import;
  if (!v) return null;
  const x = JSON.parse(v);
  return { ...x, byName: x.by ? get('SELECT name FROM users WHERE id = ?', x.by)?.name || null : null };
};

/** External placements per month: Map('YYYY-MM' -> count). Null when nothing was uploaded yet. */
export function externalByMonth() {
  if (!get('SELECT 1 AS x FROM external_placements LIMIT 1')) return null;
  return new Map(all('SELECT month, COUNT(*) AS n FROM external_placements GROUP BY month').map((r) => [r.month, r.n]));
}

export const placementsIn = (from, to) => all('SELECT * FROM external_placements WHERE month >= ? AND month <= ? ORDER BY month DESC, name COLLATE NOCASE', from, to);

// ---------- copy in the tracker spreadsheet ----------
// The list is also written to a "Placements" tab of the company tracker (the sheet the app syncs companies with), replaced
// on every upload. The app keeps working from its own copy; changes typed into that tab are not read back.
export const PLACEMENTS_TAB = 'Placements';
const SHEET_COLS = [
  ['Month', (x) => { const [y, m] = x.month.split('-'); return `${MONTHS[+m - 1]} ${y}`; }],
  ['Student ID', (x) => x.code], ['Student Name', (x) => x.name], ['Batch', (x) => x.batch],
  ['Company', (x) => x.company], ['Job Role', (x) => x.role], ['CTC', (x) => x.ctc], ['Placed Through', (x) => x.source],
  ['Placement Type', (x) => x.ptype], ['Placed Status', (x) => x.status], ['Centre', (x) => x.centre],
  ['Placed Date (as entered)', (x) => x.placed_raw], ['Added Time', (x) => x.added_at],
];

/** Write the whole list to the Placements tab (creates the tab when missing). Returns { sheet: 'written' | 'off' | 'failed' }. */
export async function writePlacementsTab() {
  const { canWriteSheet } = await import('./sheetWriter.js');
  const { sheetsApi, quoteTab } = await import('./google.js');
  if (!canWriteSheet()) return { sheet: 'off' };
  const id = getSettings().spreadsheet_id;
  try {
    const meta = await sheetsApi(id, '?fields=sheets.properties(title,sheetId,gridProperties)');
    const rows = all('SELECT * FROM external_placements ORDER BY month DESC, name COLLATE NOCASE');
    const need = { rowCount: Math.max(1000, rows.length + 50), columnCount: SHEET_COLS.length };
    const tab = (meta.sheets || []).find((x) => x.properties.title === PLACEMENTS_TAB)?.properties;
    if (!tab) {
      await sheetsApi(id, ':batchUpdate', { method: 'POST', data: { requests: [{ addSheet: { properties: { title: PLACEMENTS_TAB, gridProperties: { ...need, frozenRowCount: 1 } } } }] } });
    } else if ((tab.gridProperties?.rowCount || 0) < rows.length + 1 || (tab.gridProperties?.columnCount || 0) < need.columnCount) {
      const g = { rowCount: Math.max(tab.gridProperties?.rowCount || 0, need.rowCount), columnCount: Math.max(tab.gridProperties?.columnCount || 0, need.columnCount) };
      await sheetsApi(id, ':batchUpdate', { method: 'POST', data: { requests: [{ updateSheetProperties: { properties: { sheetId: tab.sheetId, gridProperties: g }, fields: 'gridProperties.rowCount,gridProperties.columnCount' } }] } });
    }
    await sheetsApi(id, `/values/${encodeURIComponent(`${quoteTab(PLACEMENTS_TAB)}!A:Z`)}:clear`, { method: 'POST', data: {} });
    const values = [SHEET_COLS.map(([h]) => h), ...rows.map((x) => SHEET_COLS.map(([, f]) => f(x) ?? ''))];
    await sheetsApi(id, `/values/${encodeURIComponent(`${quoteTab(PLACEMENTS_TAB)}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values } });
    setSetting('_placements_sheet', JSON.stringify({ at: nowIso(), rows: rows.length }));
    return { sheet: 'written', rows: rows.length };
  } catch (e) {
    console.warn('[placements-sheet]', e.message);
    setSetting('_placements_sheet', JSON.stringify({ at: nowIso(), error: e.message }));
    return { sheet: 'failed', error: e.message };
  }
}

export const sheetCopyInfo = () => { const v = getSettings()._placements_sheet; return v ? JSON.parse(v) : null; };
