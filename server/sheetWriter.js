// Two-way sync, app → sheet side.
// Every change made in the app (status, assessment, RSA remarks, new companies …) is queued here and written
// to the Google Sheet. Until it is written, the sheet sync keeps the app's value instead of overwriting it,
// so nothing is lost even when write access is not set up yet.
import { all, get, run, getSettings } from './db.js';
import { CLOUD, later } from './cloud.js';
import { hasServiceAccount, sheetsApi, quoteTab, a1 } from './google.js';

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
/**
 * Values are written "as if typed" (numbers stay numbers). A leading ' keeps two kinds of text as plain text:
 * text starting with = + - @ (Google would read it as a formula) and day-first dates like 04/12/2026
 * (the sheet's locale would read them as 12 April).
 */
const cell = (v) => {
  const t = String(v ?? '');
  return /^[=+\-@]/.test(t) && !/^[+-]?\d+(\.\d+)?$/.test(t) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t) ? `'${t}` : t;
};

export const canWriteSheet = () => hasServiceAccount() && !!getSettings().spreadsheet_id;

let timer, kicked = null;
function kick() {
  if (!canWriteSheet()) return;
  if (CLOUD) { // no timers after the answer: wait a moment for the other cells of this change, then write
    kicked ||= later(new Promise((r) => setTimeout(r, 500)).then(() => { kicked = null; return flushSheetQueue(); }).catch((e) => console.warn('[sheet-write]', e.message)));
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(() => flushSheetQueue().catch((e) => console.warn('[sheet-write]', e.message)), 1500);
}

/** Queue one cell: this company's row × column `col`. The latest value wins. */
export function queueSet(companyId, col, value) {
  run(
    `INSERT INTO sheet_queue(company_id, op, col, value) VALUES (?, 'set', ?, ?)
     ON CONFLICT(company_id, op, col) DO UPDATE SET value = excluded.value, error = NULL, created_at = excluded.created_at`,
    companyId, col, value == null ? '' : String(value)
  );
  kick();
}

/**
 * Queue a whole new row for a company created in the app (goes to its month tab). `ifThere` says what to do when that tab
 * already has a row with this name: nothing (default), 'fill' = update status and confirmation date and fill only the empty
 * cells, 'overwrite' = bring the whole row up to date (the company moved back to a tab it was in before).
 */
export function queueAppend(companyId, ifThere = null) {
  run("INSERT OR IGNORE INTO sheet_queue(company_id, op, col, value) VALUES (?, 'append', '', ?)", companyId, ifThere);
  kick();
}

/** Pending app changes per company key: { cols: {column: value}, append: bool } */
export function pendingByCompanyKey() {
  const out = new Map();
  for (const q of all('SELECT q.op, q.col, q.value, c.key FROM sheet_queue q JOIN companies c ON c.id = q.company_id')) {
    const p = out.get(q.key) || { cols: {}, append: false };
    if (q.op === 'append') p.append = true; else p.cols[q.col] = q.value;
    out.set(q.key, p);
  }
  return out;
}

export function queueStatus() {
  return {
    canWrite: canWriteSheet(),
    pending: get('SELECT COUNT(*) AS n FROM sheet_queue').n,
    error: get('SELECT error FROM sheet_queue WHERE error IS NOT NULL ORDER BY id DESC LIMIT 1')?.error || null,
  };
}

/**
 * Write this company's pending changes to the sheet right now and say how it went:
 * { sheet: 'saved' } | { sheet: 'off' } (no write access set up) | { sheet: 'failed', error }.
 */
export async function writeCompanyNow(companyIds) {
  const ids = [].concat(companyIds);
  if (!canWriteSheet()) return { sheet: 'off' };
  if (!ids.length) return { sheet: 'saved' };
  const where = `company_id IN (${ids.map(() => '?').join(',')})`;
  for (let i = 0; i < 2; i++) { // a write already in progress may not include this change, so wait for the next one too
    await flushSheetQueue().catch(() => {});
    if (!get(`SELECT 1 FROM sheet_queue WHERE ${where}`, ...ids)) return { sheet: 'saved' };
  }
  const err = get(`SELECT error FROM sheet_queue WHERE ${where} AND error IS NOT NULL`, ...ids)?.error;
  return { sheet: 'failed', error: err || 'Not written yet. The app retries every minute.' };
}

/** Tab names in the main sheet (null when write access is not set up, so it cannot be checked). */
export async function sheetTabTitles() {
  if (!canWriteSheet()) return null;
  const meta = await sheetsApi(getSettings().spreadsheet_id, '?fields=sheets.properties.title');
  return (meta.sheets || []).map((x) => x.properties.title);
}

let running = null;
export function flushSheetQueue() {
  if (!running) running = doFlush().finally(() => (running = null));
  return running;
}

async function doFlush() {
  if (!canWriteSheet()) return { skipped: true };
  const ops = all(
    `SELECT q.id, q.op, q.col, q.value, q.company_id, c.name, c.sheet_tab, c.data_json
     FROM sheet_queue q JOIN companies c ON c.id = q.company_id ORDER BY q.id`
  );
  if (!ops.length) return { written: 0 };
  const s = getSettings();
  const id = s.spreadsheet_id;
  let meta;
  try {
    meta = await sheetsApi(id, '?fields=sheets.properties(title,sheetId,gridProperties.columnCount)');
  } catch (e) {
    // Bad key file, sheet not shared with the service account, API not enabled… → show it in the app
    run('UPDATE sheet_queue SET error = ?', `Google Sheet access failed: ${e.message}`);
    throw e;
  }
  const tabs = new Map((meta.sheets || []).map(({ properties: p }) => [p.title, { sheetId: p.sheetId, cols: p.gridProperties?.columnCount || 26 }]));

  const byTab = new Map();
  for (const op of ops) byTab.set(op.sheet_tab, [...(byTab.get(op.sheet_tab) || []), op]);

  let written = 0;
  for (const [tab, tabOps] of byTab) {
    try {
      let header = null, headerChanged = false;
      if (!tabs.has(tab)) {
        // New month tab: same columns as the latest month tab
        header = await templateHeader(id, tab);
        headerChanged = true;
        const r = await sheetsApi(id, ':batchUpdate', { method: 'POST', data: { requests: [{ addSheet: { properties: { title: tab, gridProperties: { rowCount: 1000, columnCount: Math.max(26, header.length + 5), frozenRowCount: 1 } } } }] } });
        const p = r.replies[0].addSheet.properties;
        tabs.set(tab, { sheetId: p.sheetId, cols: p.gridProperties.columnCount });
      }
      const values = (await sheetsApi(id, `/values/${encodeURIComponent(quoteTab(tab))}`)).values || [];
      if (!header) header = (values[0] || []).map((h) => String(h).trim());
      if (!header.length) { header = await templateHeader(id, tab); headerChanged = true; }
      const colIdx = (name) => {
        let i = header.findIndex((h) => norm(h) === norm(name));
        if (i < 0) { header.push(name); i = header.length - 1; headerChanged = true; }
        return i;
      };
      const nameCol = colIdx(s.col_company);
      const rowOf = (name) => values.findIndex((r, i) => i > 0 && norm(r[nameCol]) === norm(name));

      const updates = [], appendRows = [], done = [], failed = [];
      const appended = new Set(tabOps.filter((o) => o.op === 'append').map((o) => o.company_id));
      for (const op of tabOps) {
        const data = JSON.parse(op.data_json || '{}');
        if (op.op === 'append') {
          const r = rowOf(op.name);
          if (r < 0) { Object.keys(data).forEach(colIdx); appendRows.push(data); }
          else if (op.value) {
            const always = [s.col_status, s.col_confirm_date].map(norm);
            for (const [col, v] of Object.entries(data)) {
              const i = colIdx(col), now = String(values[r][i] ?? '').trim();
              if (now === String(v ?? '').trim() || (now && op.value !== 'overwrite' && !always.includes(norm(col)))) continue;
              updates.push({ range: `${quoteTab(tab)}!${a1(i, r + 1)}`, values: [[cell(v)]] });
            }
          }
          done.push(op.id);
        } else if (appended.has(op.company_id)) {
          done.push(op.id); // already part of the appended row
        } else {
          const r = rowOf(op.name);
          if (r < 0) { failed.push([op.id, `"${op.name}" not found in tab "${tab}"`]); continue; }
          updates.push({ range: `${quoteTab(tab)}!${a1(colIdx(op.col), r + 1)}`, values: [[cell(op.value)]] });
          done.push(op.id);
        }
      }
      if (headerChanged) {
        const grid = tabs.get(tab);
        if (header.length > grid.cols) { // make room for new columns before writing to them
          await sheetsApi(id, ':batchUpdate', { method: 'POST', data: { requests: [{ appendDimension: { sheetId: grid.sheetId, dimension: 'COLUMNS', length: header.length - grid.cols } }] } });
          grid.cols = header.length;
        }
        updates.unshift({ range: `${quoteTab(tab)}!A1`, values: [header] });
      }
      if (updates.length) await sheetsApi(id, '/values:batchUpdate', { method: 'POST', data: { valueInputOption: 'USER_ENTERED', data: updates } });
      if (appendRows.length) {
        await sheetsApi(id, `/values/${encodeURIComponent(`${quoteTab(tab)}!A1`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
          method: 'POST', data: { values: appendRows.map((d) => header.map((h) => cell(d[h]))) },
        });
      }
      if (done.length) run(`DELETE FROM sheet_queue WHERE id IN (${done.map(() => '?').join(',')})`, ...done);
      failed.forEach(([qid, msg]) => run('UPDATE sheet_queue SET error = ? WHERE id = ?', msg, qid));
      written += done.length;
    } catch (e) {
      const ids = tabOps.map((o) => o.id);
      run(`UPDATE sheet_queue SET error = ? WHERE id IN (${ids.map(() => '?').join(',')})`, `Tab "${tab}": ${e.message}`, ...ids);
      console.warn('[sheet-write]', tab, e.message);
    }
  }
  return { written };
}

/** Header row for a brand-new month tab: copied from the most recently synced tab. */
async function templateHeader(id, newTab) {
  const src = get('SELECT sheet_tab FROM companies WHERE sheet_tab <> ? AND in_sheet = 1 ORDER BY last_synced_at DESC LIMIT 1', newTab)?.sheet_tab;
  if (!src) return [getSettings().col_company];
  const v = await sheetsApi(id, `/values/${encodeURIComponent(`${quoteTab(src)}!1:1`)}`);
  return (v.values?.[0] || []).map((h) => String(h).trim());
}
