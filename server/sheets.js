// Two-way sync, sheet → app side. (App → sheet is in sheetWriter.js.)
import { all, get, run, tx, nowIso, getSettings, setSetting } from './db.js';
import { setAssignees, logActivity } from './taskService.js';
import { notify } from './notify.js';
import { serviceAccountClient, sheetsApi, serviceAccountEmail } from './google.js';
import { pendingByCompanyKey, flushSheetQueue, canWriteSheet } from './sheetWriter.js';
import { readSheetDayUpdates } from './dayUpdates.js';
import { MONTHS, isClosedStatus, applyStatusChange, ensureSessionTask, applyTemplates, monthOfRow, companyKey, compactName, notifyRepeat, movedKeys, moveToConfirmMonth } from './pipeline.js';

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const list = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** Tabs to sync. Supports {month} and {prevMonth} tokens so the app follows the monthly tabs automatically. */
export function resolveTabs(spec, tz = 'Asia/Kolkata') {
  const m = Number(new Intl.DateTimeFormat('en-US', { month: 'numeric', timeZone: tz }).format(new Date())) - 1;
  return list(spec).map((t) => t.replace('{month}', MONTHS[m]).replace('{prevMonth}', MONTHS[(m + 11) % 12]));
}

/** Minimal RFC-4180 CSV parser (quoted fields, embedded commas/newlines). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Returns a 2-D array of strings (header row first). `tab` is a tab name, or { gid } for a link to one tab. */
export async function fetchTab(spreadsheetId, tab) {
  const client = await serviceAccountClient();
  if (client && typeof tab === 'string') {
    // Private sheet: share it with the service-account email.
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`;
    const res = await client.request({ url });
    return res.data.values || [];
  }
  // Sheet shared as "Anyone with the link can view": public CSV export, no credentials needed.
  const which = typeof tab === 'string' ? `sheet=${encodeURIComponent(tab)}` : `gid=${encodeURIComponent(tab.gid)}`;
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/gviz/tq?tqx=out:csv&headers=1&${which}`, { redirect: 'follow' });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith('<')) {
    throw new Error(`Cannot read ${typeof tab === 'string' ? `tab "${tab}"` : 'that sheet'} (HTTP ${res.status}). Share it as "Anyone with the link – Viewer" or configure a service account.`);
  }
  return parseCsv(text);
}

/** Map an owner cell like "Tejeswar / Vijaya" to user ids via each user's sheet alias or name. */
export function resolveOwners(raw) {
  const tokens = String(raw ?? '').split(/[\/,&+]|\band\b/i).map((t) => norm(t)).filter(Boolean);
  const users = all("SELECT id, name, sheet_alias FROM users WHERE active = 1 AND role <> 'mentor'");
  const ids = [], unmatched = [];
  for (const tok of tokens) {
    const hit = users.find((u) => {
      const aliases = list(u.sheet_alias).map(norm);
      return aliases.includes(tok) || norm(u.name) === tok || norm(u.name).split(' ')[0] === tok;
    });
    if (hit) { if (!ids.includes(hit.id)) ids.push(hit.id); } else unmatched.push(tok.replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  return { ids, unmatched };
}

let running = null;
export function syncFromSheet(opts) {
  if (!running) running = doSync(opts).finally(() => (running = null));
  return running;
}

async function doSync({ by = null } = {}) {
  const s = getSettings();
  if (!s.spreadsheet_id) throw new Error('No spreadsheet configured. Set it in Settings.');
  // Write the app's pending changes first, so the sheet we read already has them.
  if (canWriteSheet()) await flushSheetQueue().catch((e) => console.warn('[sheet-write]', e.message));

  const configured = resolveTabs(s.sheet_tabs, s.timezone);
  // Also keep reading any month tab that still has active companies (e.g. a tab the app created for new companies),
  // or companies that moved to it when they were closed.
  const extra = all('SELECT DISTINCT sheet_tab AS t FROM companies WHERE (is_active = 1 OR moved_from IS NOT NULL) AND in_sheet = 1 AND sheet_tab IS NOT NULL')
    .map((r) => r.t).filter((t) => !configured.includes(t));
  const rowsByKey = new Map();
  const readTabs = [], warnings = [];
  // The public CSV export silently returns the FIRST tab when a tab name does not exist.
  // Fetch a made-up tab once, so tabs that come back with exactly that content are known to be missing.
  const missingSig = (await serviceAccountClient()) ? null
    : await fetchTab(s.spreadsheet_id, `__no_such_tab_${Date.now()}`).then((r) => JSON.stringify(r)).catch(() => null);

  for (const tab of [...configured, ...extra]) {
    let rows;
    try {
      rows = await fetchTab(s.spreadsheet_id, tab);
    } catch (e) {
      if (configured.includes(tab)) throw e;
      warnings.push(e.message);
      continue;
    }
    if (missingSig && JSON.stringify(rows) === missingSig) { warnings.push(`Tab "${tab}" is not in the sheet yet`); continue; }
    if (!rows.length) continue;
    const header = rows[0].map((h) => String(h).trim());
    const idx = (name) => header.findIndex((h) => norm(h) === norm(name));
    const ci = idx(s.col_company), oi = idx(s.col_owner), si = idx(s.col_status);
    if (ci < 0 || oi < 0) {
      const msg = `Tab "${tab}" has no "${s.col_company}" / "${s.col_owner}" column. Check Settings → column names.`;
      if (configured.includes(tab)) throw new Error(msg);
      warnings.push(msg);
      continue;
    }
    readTabs.push(tab);
    rows.slice(1).forEach((r, i) => {
      const name = String(r[ci] ?? '').trim();
      if (!name) return;
      const data = {};
      header.forEach((h, j) => {
        const v = String(r[j] ?? '').trim();
        if (h && v && !(h in data)) data[h] = v;
      });
      const month = monthOfRow(data, tab);
      const key = companyKey(month, name);
      if (rowsByKey.has(key)) return; // same company & month in two tabs: first listed tab wins
      rowsByKey.set(key, { key, month, name, owner_raw: String(r[oi] ?? '').trim(), status: si >= 0 ? String(r[si] ?? '').trim() : '', tab, row: i + 2, data });
    });
  }

  if (!readTabs.length) throw new Error(`None of the tabs could be read: ${warnings.join(' · ') || configured.join(', ')}`);

  // Rows left behind in the old tab by companies that moved to their confirmation month.
  for (const key of movedKeys()) if (!get('SELECT 1 FROM companies WHERE key = ?', key)) rowsByKey.delete(key);

  // App changes not yet written to the sheet win over what the sheet says.
  const pending = pendingByCompanyKey();
  for (const [key, p] of pending) {
    const c = rowsByKey.get(key);
    if (!c) continue;
    Object.assign(c.data, p.cols);
    if (s.col_status in p.cols) c.status = p.cols[s.col_status];
    if (s.col_owner in p.cols) c.owner_raw = p.cols[s.col_owner];
  }

  const newTasksFor = new Map();   // userId -> [company names]
  const reassignedFor = new Map(); // userId -> [task titles]
  const rsaFor = new Map();        // userId -> [company names]
  const push = (m, k, v) => m.set(k, [...(m.get(k) || []), v]);
  const summary = { companies: rowsByKey.size, added: 0, updated: 0, tasksCreated: 0, ownerChanges: 0, tasksCancelled: 0, moved: 0, unmatchedOwners: new Set() };
  const now = nowIso();

  // A row whose date moved to another month keeps its company: found again by tab + name.
  const byTabName = new Map(all('SELECT id, name, sheet_tab FROM companies WHERE in_sheet = 1').map((co) => [`${co.sheet_tab}|${compactName(co.name)}`, co.id]));

  tx(() => {
    for (const c of rowsByKey.values()) {
      const active = c.status ? !isClosedStatus(c.status, s) : true;
      const { ids: owners, unmatched } = resolveOwners(c.owner_raw);
      unmatched.forEach((u) => summary.unmatchedOwners.add(u));
      let existing = get('SELECT * FROM companies WHERE key = ?', c.key);
      if (!existing) {
        const id = byTabName.get(`${c.tab}|${compactName(c.name)}`);
        byTabName.delete(`${c.tab}|${compactName(c.name)}`); // one row per company
        existing = id ? get('SELECT * FROM companies WHERE id = ?', id) : null;
        if (existing && !get('SELECT 1 FROM companies WHERE key = ?', c.key)) run('UPDATE companies SET key = ? WHERE id = ?', c.key, existing.id);
      } else if (byTabName.get(`${existing.sheet_tab}|${compactName(existing.name)}`) === existing.id) {
        byTabName.delete(`${existing.sheet_tab}|${compactName(existing.name)}`);
      }
      const month = c.month;
      let companyId;

      if (!existing) {
        companyId = Number(
          run(
            `INSERT INTO companies(key, name, status, owner_raw, unmatched_owners, is_active, in_sheet, sheet_tab, sheet_row, data_json, last_synced_at, req_month)
             VALUES (?,?,?,?,?,?,1,?,?,?,?,?)`,
            c.key, c.name, c.status, c.owner_raw, unmatched.join(', '), active, c.tab, c.row, JSON.stringify(c.data), now, month
          ).lastInsertRowid
        );
        owners.forEach((o) => run('INSERT INTO company_owners(company_id, user_id) VALUES (?,?)', companyId, o));
        summary.added++;
        if (active) {
          summary.tasksCreated += applyTemplates(companyId, by);
          if (ensureSessionTask(companyId, by)) summary.tasksCreated++;
          if (owners.length) owners.forEach((o) => push(newTasksFor, o, c.name));
        }
        continue;
      }

      companyId = existing.id;
      run(
        `UPDATE companies SET name=?, status=?, owner_raw=?, unmatched_owners=?, is_active=?, in_sheet=1, sheet_tab=?, sheet_row=?, data_json=?, last_synced_at=?, req_month=? WHERE id=?`,
        c.name, c.status, c.owner_raw, unmatched.join(', '), active, c.tab, c.row, JSON.stringify(c.data), now, month, companyId
      );
      summary.updated++;

      // Ownership change in the sheet → move open work to the new owner(s)
      const before = all('SELECT user_id FROM company_owners WHERE company_id = ?', companyId).map((r) => r.user_id).sort();
      const after = [...owners].sort();
      if (before.join() !== after.join()) {
        run('DELETE FROM company_owners WHERE company_id = ?', companyId);
        owners.forEach((o) => run('INSERT INTO company_owners(company_id, user_id) VALUES (?,?)', companyId, o));
        summary.ownerChanges++;
        if (owners.length) {
          const open = all("SELECT id, title FROM tasks WHERE company_id = ? AND status IN ('open','submitted')", companyId);
          for (const t of open) {
            setAssignees(t.id, owners);
            logActivity(t.id, by, 'reassigned', `Owner in sheet changed to "${c.owner_raw}"`);
            owners.filter((o) => !before.includes(o)).forEach((o) => push(reassignedFor, o, `${c.name}: ${t.title}`));
          }
          // First owner for this company → ask them to schedule a session
          if (!before.length && ensureSessionTask(companyId, by)) owners.forEach((o) => push(newTasksFor, o, c.name));
        }
      }

      // Status changed in the sheet → closed: stop reminders; done/closed: ask for drill-downs & RSA remarks
      if ((existing.status || '') !== (c.status || '')) {
        const r = applyStatusChange(companyId, existing.status, c.status, by);
        summary.tasksCancelled += r.cancelled;
        if (r.rsaTaskId) owners.forEach((o) => push(rsaFor, o, c.name));
      }
    }
    // Companies removed from a tab we read. (Companies in other tabs, or still waiting to be added to the sheet, stay.)
    const keys = new Set(rowsByKey.keys());
    for (const co of all('SELECT id, key, sheet_tab FROM companies WHERE in_sheet = 1')) {
      if (readTabs.includes(co.sheet_tab) && !keys.has(co.key) && !pending.get(co.key)?.append) run('UPDATE companies SET in_sheet = 0 WHERE id = ?', co.id);
    }
    // Closed straight in the sheet with a confirmation date in another month: move to that month, as the app does.
    for (const co of all('SELECT id FROM companies WHERE in_sheet = 1 AND is_active = 0')) {
      const m = moveToConfirmMonth(co.id);
      if (m && !m.clash) summary.moved++;
    }
  });

  // Batched notifications — one message per person, not one per task
  const names = (arr) => `${arr.slice(0, 6).join(', ')}${arr.length > 6 ? ` +${arr.length - 6} more` : ''}`;
  for (const [uid, cos] of newTasksFor) {
    await notify([uid], {
      type: 'assigned',
      title: `${cos.length} new compan${cos.length > 1 ? 'ies' : 'y'} assigned to you`,
      body: `${names(cos)}\nOpen each one and pick when you will take the guidance meet / mock interview.`,
      url: '/tasks?scope=mine',
    });
  }
  for (const [uid, items] of reassignedFor) {
    await notify([uid], { type: 'assigned', title: 'Tasks reassigned to you', body: items.slice(0, 6).join('\n'), url: '/tasks?scope=mine' });
  }
  for (const [uid, cos] of rsaFor) {
    await notify([uid], { type: 'assigned', title: 'Add reference document, drill-downs & RSA', body: `Process finished for: ${names(cos)}`, url: '/tasks?scope=mine' });
  }

  // Repeat companies: the new owners read the old drill-downs first
  for (const [uid, cos] of newTasksFor) {
    for (const name of cos) {
      const co = get('SELECT id FROM companies WHERE name = ? AND in_sheet = 1 ORDER BY id DESC', name);
      if (co) await notifyRepeat(co.id, [uid]).catch(() => {});
    }
  }

  // Past companies (history sheets): refreshed once an hour, or on a manual sync
  const lastHist = Date.parse(getSettings()._history_synced_at || '') || 0;
  if (by || Date.now() - lastHist > 3600_000) {
    try { summary.history = await syncHistory(); } catch (e) { warnings.push(`History: ${e.message}`); }
  }
  // Day updates typed straight into the Day_updates tab
  try { summary.dayUpdates = await readSheetDayUpdates(); } catch (e) { warnings.push(`Day updates: ${e.message}`); }

  const result = { ...summary, unmatchedOwners: [...summary.unmatchedOwners], tabs: readTabs, warnings, at: nowIso() };
  setSetting('last_sync_at', result.at);
  setSetting('last_sync_result', JSON.stringify(result));
  return result;
}

// ---------- reading any Google Sheet from its link ----------
export const sheetIdOf = (url) => String(url || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/)?.[1] || null;

/** Tabs of a spreadsheet the service account can open ([{ sheetId, title }]), or null without access. */
async function sheetTabs(id) {
  if (!(await serviceAccountClient())) return null;
  const m = await sheetsApi(id, '?fields=sheets.properties(sheetId,title)').catch(() => null);
  return m?.sheets?.map((x) => x.properties) || null;
}

/** Clear message for "cannot open this sheet". */
function noAccess(e) {
  if (!/401|403|permission|Cannot read/i.test(e.message)) return e;
  const sa = serviceAccountEmail();
  return new Error(`No access to this sheet. Share it with ${sa ? `${sa} as Viewer` : 'the app'} (or set it to "Anyone with the link can view").`);
}

/** Rows (header first) of the tab in a sheet link (#gid=...), through the service account or the public CSV export. */
export async function readSheetLink(url) {
  const id = sheetIdOf(url);
  if (!id) throw new Error('Not a Google Sheets link');
  const gid = String(url).match(/[#&?]gid=(\d+)/)?.[1] || '0';
  const title = (await sheetTabs(id))?.find((t) => String(t.sheetId) === gid)?.title;
  try { return await fetchTab(id, title || { gid }); } catch (e) { throw noAccess(e); }
}

// ---------- history: companies handled before ----------
const HIST_COLS = {
  name: ['companyname', 'company', 'companies', 'nameofthecompany', 'organisation', 'organization', 'client', 'clientname'],
  date: ['date', 'requirementcommunicationdate', 'drivedate', 'interviewdate', 'month'],
  status: ['status', 'companystatus', 'hiringstatus', 'result'],
  ref_doc: ['referencesdocs', 'referencedocs', 'referencedocument', 'referencedocuments', 'references', 'reference', 'referencedoc'],
  drilldowns: ['drilldowns', 'drilldown', 'drilldownlink', 'drilldowndoc', 'drilldowndocument', 'drilldownsdoc'],
  rsa: ['rsa', 'rsadoc', 'rsadocument', 'rsasummary', 'psmremarks', 'rsaremarks'],
  hiring_intel: ['hiringintelligence', 'hidoc', 'hidocwithin24hoursofeachround'],
  remarks: ['remarks', 'comments', 'notes'],
};
const flat = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isUrl = (v) => /^https?:\/\/\S+$/i.test(String(v || '').trim());
const firstUrl = (v) => String(v || '').match(/https?:\/\/\S+/)?.[0] || '';

/**
 * Company rows of one history tab. The header is the first row (of the first 15) with a company-name column.
 * Every column whose header mentions "question" is collected as the previously asked questions; drill-down text
 * that is not a link is treated as questions too. The whole row is kept for the "all details" view.
 */
function parseHistoryTab(rows, tab) {
  const hi = rows.slice(0, 15).findIndex((r) => r.some((h) => HIST_COLS.name.includes(flat(h))));
  if (hi < 0) return null;
  const headerRaw = rows[hi].map((h) => String(h ?? '').trim());
  const header = headerRaw.map(flat);
  const col = Object.fromEntries(Object.entries(HIST_COLS).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))]));
  const qCols = header.map((h, i) => (h.includes('question') ? i : -1)).filter((i) => i >= 0);
  const val = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const name = val(r, col.name);
    if (!name || /^\d/.test(name)) continue;
    const filled = r.filter((c) => String(c ?? '').trim()).length;
    if (filled < 2) continue;
    const drillRaw = val(r, col.drilldowns);
    const questions = qCols.map((i) => [headerRaw[i], val(r, i)]).filter(([, v]) => v)
      .map(([h, v]) => (qCols.length > 1 ? `${h}:\n${v}` : v));
    if (drillRaw && !isUrl(drillRaw) && drillRaw.length > 40) questions.push(drillRaw.replace(firstUrl(drillRaw), '').trim());
    const data = Object.fromEntries(headerRaw.map((h, i) => [h || `Column ${i + 1}`, val(r, i)]).filter(([, v]) => v));
    out.push({
      name, tab, date: val(r, col.date), status: val(r, col.status),
      ref_doc: firstUrl(val(r, col.ref_doc)) || val(r, col.ref_doc), drilldowns: firstUrl(drillRaw) || (drillRaw.length <= 40 ? drillRaw : ''),
      rsa: val(r, col.rsa), hiring_intel: val(r, col.hiring_intel), remarks: val(r, col.remarks),
      questions: questions.join('\n\n'), data_json: JSON.stringify(data),
    });
  }
  return out;
}

/** Tabs to read for one source: a tab name in the tracker sheet, or a link (every tab it can open, else the linked tab). */
async function historySource(src, s) {
  const id = sheetIdOf(src);
  if (!id) {
    if (!s.spreadsheet_id) return [];
    return [{ tab: src, rows: await fetchTab(s.spreadsheet_id, src) }];
  }
  const tabs = await sheetTabs(id);
  if (tabs?.length) {
    const out = [];
    for (const t of tabs) out.push({ tab: t.title, rows: await fetchTab(id, t.title) });
    return out;
  }
  return [{ tab: '', rows: await readSheetLink(src) }];
}

/**
 * Read every history source (Settings, Drill-down history). Rows replace the previous copy of that source.
 * A source that cannot be read is reported in `_history_status` and the others still load. Returns the number of companies read.
 */
export async function syncHistory() {
  const s = getSettings();
  const sources = String(s.history_sources || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  let total = 0;
  const status = [];
  for (const src of sources) {
    try {
      const sets = await historySource(src, s);
      const parsed = sets.map((x) => parseHistoryTab(x.rows, x.tab)).filter(Boolean);
      if (!parsed.length) throw new Error('No "Company Name" column found');
      const items = parsed.flat();
      tx(() => {
        run('DELETE FROM company_history WHERE source = ?', src);
        for (const x of items) {
          run(`INSERT INTO company_history(source, name, name_key, date_text, status, ref_doc, drilldowns, rsa, hiring_intel, remarks, questions, tab, data_json)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            src, x.name, compactName(x.name), x.date, x.status, x.ref_doc, x.drilldowns, x.rsa, x.hiring_intel, x.remarks, x.questions, x.tab, x.data_json);
        }
      });
      total += items.length;
      status.push({ source: src, ok: true, companies: items.length, tabs: parsed.length, questions: items.filter((x) => x.questions).length });
    } catch (e) {
      status.push({ source: src, ok: false, error: e.message.slice(0, 300) });
    }
  }
  setSetting('_history_synced_at', nowIso());
  setSetting('_history_status', JSON.stringify(status));
  return total;
}
