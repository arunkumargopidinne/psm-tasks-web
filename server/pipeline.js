// Company workflow: assign → schedule guidance meet / mock interview → assessment → status → drill-downs & RSA.
// Each step is a task, so it shows in "My tasks" and gets reminders until it is done.
import { all, get, run, tx, nowIso, addHours, getSettings } from './db.js';
import { createTask, setAssignees, logActivity, sessionNextReminder, companyOwnerIds } from './taskService.js';
import { queueSet, queueAppend } from './sheetWriter.js';
import { bankSummary, idsWithBank } from './questionBank.js';

const list = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const canon = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z]/g, '');

// ---------- statuses ----------
export const STATUSES = ['Not yet started', 'Started', 'In progress', 'Process done', 'Hired & Closed', 'Rejected & Closed', 'Hold', 'Drop'];
/** After these, the owner must write drill-downs & RSA remarks. */
/** These ask for a confirmation date, and the company then belongs to the month of that date. */
export const CONFIRM_STATUSES = ['Hired & Closed', 'Rejected & Closed'];
export const RSA_STATUSES = ['Process done', 'Hired & Closed', 'Rejected & Closed'];
const ALIASES = {
  yettostart: 'Not yet started', notstarted: 'Not yet started', active: 'Started',
  inprogress: 'In progress', processcompleted: 'Process done', completed: 'Process done',
  hiredclosed: 'Hired & Closed', closedandrejected: 'Rejected & Closed', rejected: 'Rejected & Closed',
  onhold: 'Hold', dropped: 'Drop',
  closedbeforestart: 'Drop', closedbeforefirst: 'Drop', requirementclosed: 'Drop',
};
STATUSES.forEach((st) => (ALIASES[canon(st)] = st));
/** Maps older sheet spellings ("Yet to Start", "Inprogress", "Closed and Rejected") to the 8 standard statuses. */
export const canonicalStatus = (s) => ALIASES[canon(s)] || null;

export function isClosedStatus(status, s = getSettings()) {
  if (!canon(status)) return false;
  const st = canonicalStatus(status);
  return list(s.closed_statuses).some((x) => canon(x) === canon(status) || (st && canonicalStatus(x) === st));
}
const needsRsa = (status) => RSA_STATUSES.includes(canonicalStatus(status));

// ---------- dates & months ----------
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');

/** Sheet dates are day-first ("05/11/2026", "09-11-2026"); also accepts ISO and Excel serial numbers. */
export function parseSheetDate(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) return { y: Number(m[3].length === 2 ? `20${m[3]}` : m[3]), m: Number(m[2]), d: Number(m[1]) };
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (/^\d{5}(\.\d+)?$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 864e5); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; }
  const t = Date.parse(s);
  if (!Number.isNaN(t) && /[a-z]/i.test(s)) { const d = new Date(t); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; }
  return null;
}
export function todayParts(tz = getSettings().timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}
export const monthKeyOf = (p) => (p && p.m >= 1 && p.m <= 12 ? `${p.y}-${pad(p.m)}` : null);
export const sheetDate = (p) => `${pad(p.d)}/${pad(p.m)}/${p.y}`;
/** Monthly tabs are named like the existing ones: "November", "December", … */
export const tabForMonth = (key) => MONTHS[Number(key.slice(5, 7)) - 1];

/** 'November' + a nearby month ('2026-11') → '2026-11'. The year is the one closest to `near` (default: this month). */
export function monthOfTab(tab, near = null) {
  const m = MONTHS.findIndex((x) => x.toLowerCase() === String(tab ?? '').trim().toLowerCase()) + 1;
  if (!m) return null;
  const t = todayParts();
  const [ny, nm] = near ? near.split('-').map(Number) : [t.y, t.m];
  const best = [ny - 1, ny, ny + 1].map((y) => ({ y, d: Math.abs((y * 12 + m) - (ny * 12 + nm)) })).sort((a, b) => a.d - b.d)[0];
  return monthKeyOf({ y: best.y, m });
}

/**
 * Month of a sheet row: the month its tab is named after (a company in the "November" tab counts in November),
 * else its Requirement Communication Date, else this month.
 */
export function monthOfRow(data, tab) {
  const s = getSettings();
  const fromDate = monthKeyOf(parseSheetDate(data[s.col_req_date]));
  // a closed company sits in the tab of its confirmation month: that date also gives the right year
  const confirmed = monthKeyOf(parseSheetDate(data[s.col_confirm_date]));
  if (confirmed && monthOfTab(tab, confirmed) === confirmed) return confirmed;
  return monthOfTab(tab, fromDate) || fromDate || monthKeyOf(todayParts());
}

// ---------- company names ----------
const LEGAL_ENDINGS = new Set(['pvt', 'private', 'ltd', 'limited', 'inc', 'llc', 'llp', 'corp', 'co']);
/** "TGH Software Solutions Pvt. Ltd" → "tghsoftwaresolutions", "SD WoT" → "sdwot". */
export function compactName(name) {
  const words = String(name ?? '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && LEGAL_ENDINGS.has(words.at(-1))) words.pop();
  return words.join('');
}
/** A company is one requirement per month: the same company in a later month is a new row. */
export const companyKey = (month, name) => `${month}|${compactName(name)}`;

export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
/** Loose match for names typed differently in the report and the sheet: "SD WoT" = "SDWOT", "QTrino Labs" = "QTrino", "DeepKlarity" = "Deepkarity". */
export function sameCompany(a, b) {
  const x = compactName(a), y = compactName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 5 && long.startsWith(short)) return true;
  return short.length >= 6 && editDistance(x, y) <= 1; // one typo; two is too loose ("SuperMoney" ≠ "Superfone")
}
/** Best match for `name` in `items`: the same name first, then a loose match. */
export function findCompany(items, name, nameOf = (x) => x.name) {
  const key = compactName(name);
  return items.find((x) => compactName(nameOf(x)) === key) || items.find((x) => sameCompany(nameOf(x), name)) || null;
}

/** "5 Dec, 3:00 pm" in the team's timezone. */
export function fmtWhen(iso, tz = getSettings().timezone) {
  return new Date(iso).toLocaleString('en-IN', { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
function dashDate(iso, tz = getSettings().timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year}`;
}

// ---------- company data ----------
export function companyData(companyId) {
  return JSON.parse(get('SELECT data_json FROM companies WHERE id = ?', companyId)?.data_json || '{}');
}
/** Update one column of a company in the app and queue it for the sheet. */
export function setCompanyField(companyId, col, value) {
  const data = companyData(companyId);
  data[col] = value == null ? '' : String(value);
  run('UPDATE companies SET data_json = ? WHERE id = ?', JSON.stringify(data), companyId);
  queueSet(companyId, col, data[col]);
}

const ownerSheetName = (u) => list(u.sheet_alias)[0] || u.name;

/** Task templates (Settings → Auto-created tasks) for a new active company. Returns how many were created. */
export function applyTemplates(companyId, by = null) {
  if (getSettings().auto_tasks !== '1') return 0;
  const owners = companyOwnerIds(companyId);
  const templates = all('SELECT * FROM task_templates WHERE enabled = 1 ORDER BY sort, id');
  for (const t of templates) {
    createTask({
      title: t.title, description: t.description, companyId, assignees: owners, createdBy: by, source: 'template', templateId: t.id,
      dueAt: t.due_in_days ? addHours(24 * t.due_in_days) : null, reminderHours: t.reminder_interval_hours,
    });
  }
  return templates.length;
}

// ---------- assigning ----------
const SESSION_TITLE = 'Schedule guidance meet / mock interview';

/** Creates the "schedule a session" step the first time a company gets an owner. Returns the task id or null. */
export function ensureSessionTask(companyId, by = null) {
  const c = get('SELECT id, name, is_active FROM companies WHERE id = ?', companyId);
  const owners = companyOwnerIds(companyId);
  if (!c || !c.is_active || !owners.length) return null;
  if (get("SELECT 1 FROM tasks WHERE company_id = ? AND kind = 'session' AND status <> 'cancelled'", companyId)) return null;
  return createTask({
    title: SESSION_TITLE, kind: 'session', companyId, assignees: owners, createdBy: by,
    description: `Pick the date and time for the guidance meet or mock interviews for ${c.name}. You get a reminder 1 hour before it starts.`,
    reminderHours: Number(getSettings().default_reminder_hours) || 5, source: 'workflow', note: 'Company assigned',
  });
}

/**
 * Set a company's owners from the app. Open tasks move to the new owners, the sheet's owner column is
 * updated and new owners get a "schedule a session" step. Returns { added: [userIds], sessionTaskId }.
 */
export function assignCompany(companyId, ownerIds, by) {
  return tx(() => {
    const s = getSettings();
    const before = companyOwnerIds(companyId);
    const ids = [...new Set(ownerIds.map(Number))].filter((id) => get('SELECT 1 FROM users WHERE id = ? AND active = 1', id));
    run('DELETE FROM company_owners WHERE company_id = ?', companyId);
    ids.forEach((u) => run('INSERT INTO company_owners(company_id, user_id) VALUES (?,?)', companyId, u));
    const names = ids.map((u) => ownerSheetName(get('SELECT name, sheet_alias FROM users WHERE id = ?', u)));
    run("UPDATE companies SET owner_raw = ?, unmatched_owners = '' WHERE id = ?", names.join(' / '), companyId);
    setCompanyField(companyId, s.col_owner, names.join(' / '));
    if (ids.length && before.sort().join() !== [...ids].sort().join()) {
      for (const t of all("SELECT id FROM tasks WHERE company_id = ? AND status IN ('open','submitted')", companyId)) {
        setAssignees(t.id, ids);
        logActivity(t.id, by, 'reassigned', names.join(', '));
      }
    }
    // First owner for a company added without one → its auto-created tasks start now
    if (!before.length && ids.length && get('SELECT is_active FROM companies WHERE id = ?', companyId)?.is_active && !get("SELECT 1 FROM tasks WHERE company_id = ? AND source = 'template'", companyId)) applyTemplates(companyId, by);
    return { added: ids.filter((u) => !before.includes(u)), sessionTaskId: ensureSessionTask(companyId, by) };
  });
}

// ---------- status ----------
/**
 * React to a status change (from the app or the sheet). Returns { cancelled, rsaTaskId }.
 * Closed → stop reminders on unfinished work. Process done / Hired & Closed / Rejected & Closed → ask for RSA remarks.
 */
export function applyStatusChange(companyId, oldStatus, newStatus, by = null) {
  const s = getSettings();
  const out = { cancelled: 0, rsaTaskId: null };
  if (isClosedStatus(newStatus, s) && !isClosedStatus(oldStatus, s) && s.close_tasks_on_company_close === '1') {
    for (const t of all("SELECT id FROM tasks WHERE company_id = ? AND status = 'open' AND kind <> 'rsa'", companyId)) {
      run("UPDATE tasks SET status = 'cancelled', next_reminder_at = NULL, updated_at = ? WHERE id = ?", nowIso(), t.id);
      logActivity(t.id, by, 'cancelled', `Company status: "${newStatus}"`);
      out.cancelled++;
    }
  }
  if (needsRsa(newStatus) && !needsRsa(oldStatus) && !String(companyData(companyId)[s.col_rsa] || '').trim()) out.rsaTaskId = ensureRsaTask(companyId, newStatus, by);
  return out;
}

export function ensureRsaTask(companyId, status, by = null) {
  const owners = companyOwnerIds(companyId);
  if (!owners.length || get("SELECT 1 FROM tasks WHERE company_id = ? AND kind = 'rsa' AND status = 'open'", companyId)) return null;
  return createTask({
    title: 'Add reference document, drill-downs & RSA', kind: 'rsa', companyId, assignees: owners, createdBy: by, source: 'workflow',
    description: `Status is now “${status}”. Add the reference document link, the drill-downs link (questions asked in each round) and the RSA remarks. They go straight into the sheet, and reminders stop once the RSA remarks are saved.`,
    reminderHours: Number(getSettings().default_reminder_hours) || 5, note: `Status changed to "${status}"`,
  });
}

/** Status change made in the app: saves it, writes it to the sheet and runs the hooks above. */
export function setCompanyStatus(companyId, status, by) {
  return tx(() => {
    const c = get('SELECT status FROM companies WHERE id = ?', companyId);
    const s = getSettings();
    run('UPDATE companies SET status = ?, is_active = ? WHERE id = ?', status, isClosedStatus(status, s) ? 0 : 1, companyId);
    setCompanyField(companyId, s.col_status, status);
    return applyStatusChange(companyId, c?.status, status, by);
  });
}

const monthsApart = (a, b) => Math.abs((a.slice(0, 4) - b.slice(0, 4)) * 12 + (a.slice(5, 7) - b.slice(5, 7)));

/** Month keys ("2026-11|medibuddy") whose sheet rows were left behind when the company moved to its confirmation month. */
export function movedKeys() {
  const out = new Set();
  for (const c of all('SELECT moved_from FROM companies WHERE moved_from IS NOT NULL')) JSON.parse(c.moved_from).forEach((k) => out.add(k));
  return out;
}

/**
 * A company that is Hired & Closed / Rejected & Closed belongs to the month of its confirmation date, not the month the
 * requirement came in. It moves there in the app, and its full row is added to that month's sheet tab. The old row stays
 * in the old tab as it was; its key is remembered in moved_from so the sync does not bring it back as another company.
 * Returns { month, tab } when moved, { month, tab, clash: true } when that month already has this company, else null.
 */
export function moveToConfirmMonth(companyId) {
  return tx(() => {
    const s = getSettings();
    const c = get('SELECT id, key, name, status, req_month, data_json, moved_from FROM companies WHERE id = ? AND in_sheet = 1', companyId);
    if (!c || !CONFIRM_STATUSES.includes(canonicalStatus(c.status))) return null;
    const date = parseSheetDate(JSON.parse(c.data_json || '{}')[s.col_confirm_date]);
    const month = monthKeyOf(date);
    if (!month || !c.req_month || month === c.req_month) return null;
    // tabs carry no year, so a date a year or more away (a typing mistake) or in the future moves nothing
    if (`${month}-${pad(date.d)}` > isoDay(0) || monthsApart(month, c.req_month) > 11) return null;

    const tab = tabForMonth(month);
    const key = companyKey(month, c.name);
    const other = get('SELECT id, in_sheet FROM companies WHERE key = ? AND id <> ?', key, c.id);
    if (other?.in_sheet) return { month, tab, clash: true };
    if (other) run('UPDATE companies SET key = ? WHERE id = ?', `${key}|removed-${other.id}`, other.id);

    const old = JSON.parse(c.moved_from || '[]');
    const left = [...new Set([...old, c.key])].filter((k) => k !== key);
    run('UPDATE companies SET key = ?, req_month = ?, sheet_tab = ?, sheet_row = NULL, moved_from = ? WHERE id = ?', key, month, tab, left.length ? JSON.stringify(left) : null, c.id);
    // changes waiting for the old tab go out with the new row instead
    run('DELETE FROM sheet_queue WHERE company_id = ?', c.id);
    queueAppend(c.id, old.includes(key) ? 'overwrite' : 'fill');
    return { month, tab };
  });
}

/**
 * Remarks after the process: reference document (link), drill-downs (link: questions asked in each round)
 * and RSA remarks (short text). Saving the RSA remarks closes the open step, so its reminders stop.
 * `r` holds only the fields being changed. Returns the closed task ids.
 */
export function saveRemarks(companyId, r, by) {
  const s = getSettings();
  return tx(() => {
    if (r.ref !== undefined) setCompanyField(companyId, s.col_ref_doc, r.ref);
    if (r.drill !== undefined) setCompanyField(companyId, s.col_drilldown, r.drill);
    if (r.rsa !== undefined) setCompanyField(companyId, s.col_rsa, r.rsa);
    if (r.doc !== undefined) setCompanyField(companyId, s.col_rsa_doc || 'RSA Document', r.doc);
    if (!String(companyData(companyId)[s.col_rsa] || '').trim()) return [];
    const open = all("SELECT id FROM tasks WHERE company_id = ? AND kind = 'rsa' AND status = 'open'", companyId);
    open.forEach((t) => completeTask(t.id, by, 'Remarks saved'));
    return open.map((t) => t.id);
  });
}

// ---------- sessions ----------
export const SESSION_TYPES = ['Guidance meet', 'Mock interview'];

const AFTER_SCHEDULE = 'After the session, mark it done with what was covered and how many students attended. If it cannot happen, reschedule it and say why.';

/** Schedule (or reschedule) a session task. */
export function scheduleSession(task, { type, when, how, reason }, by) {
  const whenIso = new Date(when).toISOString();
  const meta = { ...JSON.parse(task.meta_json || '{}'), type, how: how || '' };
  const label = `${type} · ${fmtWhen(whenIso)}`;
  tx(() => {
    run('UPDATE tasks SET due_at = ?, meta_json = ?, title = ?, description = ?, next_reminder_at = ?, updated_at = ? WHERE id = ?',
      whenIso, JSON.stringify(meta), label, AFTER_SCHEDULE, sessionNextReminder(whenIso, task.reminder_interval_hours), nowIso(), task.id);
    logActivity(task.id, by, task.due_at ? 'rescheduled' : 'scheduled', `${label}${how ? ` · ${how}` : ''}${reason ? ` — reason: ${reason}` : ''}`);
    if (task.company_id) setCompanyField(task.company_id, getSettings().col_training, `${dashDate(whenIso)} (${type.toLowerCase()} scheduled)`);
  });
  return label;
}

/** Extra session for a company (e.g. mock interviews after the guidance meet), created already scheduled. */
export function createScheduledSession(companyId, { type, when, how }, by) {
  const id = createTask({
    title: SESSION_TITLE, kind: 'session', companyId, assignees: companyOwnerIds(companyId).length ? companyOwnerIds(companyId) : [by],
    createdBy: by, source: 'workflow', reminderHours: Number(getSettings().default_reminder_hours) || 5,
  });
  scheduleSession(get('SELECT * FROM tasks WHERE id = ?', id), { type, when, how }, by);
  return id;
}

// ---------- assessments ----------
/** "18 of 40 submitted, 22 pending" (or "18 submitted" when the total is not known). */
export function progressText(m) {
  if (m.submitted == null && !m.expected) return '';
  const done = m.submitted ?? 0;
  if (!m.expected) return `${done} submitted`;
  const left = Math.max(m.expected - done, 0);
  return `${done} of ${m.expected} submitted${left ? `, ${left} pending` : ''}`;
}

/**
 * Assignment / assessment step: the ASE(s) get reminders every `interval` hours with how many have submitted,
 * until everyone has (`expected`) or they mark it done. `sheet`: responses sheet link that is counted automatically.
 */
export function createAssessment(companyId, { round, details, link, deadline, interval, expected = null, sheet = '', files = [] }, by) {
  const owners = companyOwnerIds(companyId).length ? companyOwnerIds(companyId) : [by];
  const deadlineIso = new Date(deadline).toISOString();
  const h = Number(interval) || 12;
  const id = tx(() => {
    const first = Math.min(Date.now() + h * 3600_000, Date.parse(deadlineIso) - 3600_000);
    const tid = createTask({
      title: `${round || 'Assessment'}: make sure all students submit`, kind: 'assessment', companyId, assignees: owners,
      description: details || '', dueAt: deadlineIso, reminderHours: h, createdBy: by, source: 'workflow',
      meta: { round: round || 'Assessment', link: link || '', expected: expected || null, submitted: null, sheet: sheet || '' },
      firstReminderAt: new Date(Math.max(first, Date.now() + 5 * 60_000)).toISOString(),
    });
    files.forEach((f) => run('INSERT INTO task_files(task_id, original_name, stored_name, mime, size) VALUES (?,?,?,?,?)', tid, f.original_name, f.stored_name, f.mime, f.size));
    return tid;
  });
  writeAssessmentColumn(companyId);
  return id;
}

/** The sheet's Assessment column lists every assessment of the company with its deadline and state. */
export function writeAssessmentColumn(companyId) {
  const rows = all("SELECT due_at, status, meta_json, description FROM tasks WHERE company_id = ? AND kind = 'assessment' AND status <> 'cancelled' ORDER BY created_at", companyId);
  const text = rows.map((t) => {
    const m = JSON.parse(t.meta_json || '{}');
    const what = [m.link, t.description].filter(Boolean).join(' · ');
    const p = progressText(m);
    return `${m.round}${what ? `: ${what}` : ''} | Deadline ${fmtWhen(t.due_at)}${t.status === 'approved' ? ' | Done' : ''}${p ? ` | ${p}` : ''}`;
  }).join('\n');
  setCompanyField(companyId, getSettings().col_assessment, text);
}

// ---------- finishing a workflow step ----------
/** Close a workflow step (no review needed) and write the result to the sheet. */
export function completeTask(taskId, by, detail = null) {
  const t = get('SELECT * FROM tasks WHERE id = ?', taskId);
  if (!t) return;
  const now = nowIso();
  run("UPDATE tasks SET status = 'approved', completed_at = ?, next_reminder_at = NULL, updated_at = ? WHERE id = ?", now, now, taskId);
  logActivity(taskId, by, 'completed', detail);
  if (!t.company_id) return;
  if (t.kind === 'session' && t.due_at) {
    const m = JSON.parse(t.meta_json || '{}');
    const extra = [m.attended ? `${m.attended} students` : '', m.hours ? `${m.hours} h` : ''].filter(Boolean).join(', ');
    setCompanyField(t.company_id, getSettings().col_training, `${dashDate(t.due_at)} (${String(m.type || 'session').toLowerCase()} taken${extra ? `, ${extra}` : ''})`);
  }
  if (t.kind === 'assessment') writeAssessmentColumn(t.company_id);
}

/** Reminder text for one task, depending on its step. */
export function reminderLine(t, now = nowIso()) {
  const co = t.company_name ? `${t.company_name}: ` : '';
  const m = JSON.parse(t.meta_json || '{}');
  if (t.kind === 'session') {
    if (!t.due_at) return `${co}schedule the guidance meet / mock interview. When will you take it?`;
    if (t.due_at > now) return `${co}${m.type || 'Session'} at ${fmtWhen(t.due_at)}${m.how ? ` (${m.how})` : ''}`;
    return `${co}${m.type || 'Session'} was at ${fmtWhen(t.due_at)}. Mark it done, or reschedule and say why it did not happen`;
  }
  if (t.kind === 'assessment') {
    const hrs = Math.round((Date.parse(t.due_at) - Date.parse(now)) / 3600_000);
    const p = progressText(m);
    return hrs > 0
      ? `${co}${m.round || 'Assignment'}: ${p ? `${p}. ` : ''}Deadline in ${hrs < 48 ? `${hrs}h` : `${Math.round(hrs / 24)} days`}. Make sure all students submit`
      : `${co}${m.round || 'Assignment'}: deadline passed (${fmtWhen(t.due_at)}). ${p ? `${p}. ` : ''}Follow up, then mark it done`;
  }
  if (t.kind === 'rsa') return `${co}add the reference document, drill-downs & RSA remarks`;
  return `${co}${t.title}${t.due_at && t.due_at < now ? ' (OVERDUE)' : ''}`;
}

// ---------- adding companies from a file / another sheet ----------
const FIELD_ALIASES = {
  'company name': ['company', 'name', 'company name', 'organisation', 'organization'],
  'job role': ['role', 'job role', 'position', 'designation', 'job title'],
  'package(lpa)': ['package', 'ctc', 'package(lpa)', 'package (lpa)', 'lpa', 'salary'],
  'no of openings': ['openings', 'no of openings', 'no. of openings', 'vacancies', 'positions'],
  'requirement communication date': ['date', 'requirement date', 'requirement communication date', 'communication date'],
  'job description': ['jd', 'job description', 'description'],
  'company category': ['category', 'company category', 'track', 'tech stack'],
  'hiring type': ['hiring type', 'type'],
};

/** Columns the main sheet uses (so imported files only fill real sheet columns). */
export function knownColumns() {
  const s = getSettings();
  const cols = new Set([s.col_company, s.col_owner, s.col_status, s.col_req_date, s.col_training, s.col_assessment, s.col_rsa, 'Job Role', 'Package(LPA)', 'No of Openings', 'No of Students Applied', 'No of Students Placed']);
  for (const r of all('SELECT data_json FROM companies ORDER BY last_synced_at DESC LIMIT 50')) Object.keys(JSON.parse(r.data_json || '{}')).forEach((k) => cols.add(k));
  return [...cols];
}

/** 2-D rows (header first) from a CSV/Excel/sheet → company drafts mapped onto the sheet's column names. */
export function draftsFromRows(rows) {
  const s = getSettings();
  const header = (rows[0] || []).map((h) => String(h ?? '').trim());
  const known = knownColumns();
  const norm = (x) => String(x ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const target = header.map((h) => {
    const n = norm(h);
    const exact = known.find((k) => norm(k) === n);
    if (exact) return exact;
    const alias = Object.entries(FIELD_ALIASES).find(([, a]) => a.includes(n));
    return alias ? known.find((k) => norm(k) === alias[0]) || null : null;
  });
  const nameCol = target.indexOf(s.col_company);
  if (nameCol < 0) throw Object.assign(new Error(`No company name column found. Name a column "${s.col_company}".`), { status: 400 });
  return rows.slice(1).map((r) => {
    const data = {};
    target.forEach((col, i) => { const v = String(r[i] ?? '').trim(); if (col && v && !(col in data)) data[col] = v; });
    return data;
  }).filter((d) => d[s.col_company]);
}

/** Older databases: fill in the month (from "Requirement Communication Date") once. */
export function backfillMonths() {
  const col = getSettings().col_req_date;
  // Dec 2026: a company's month is its tab's month. Move companies (also in tabs no longer synced) once.
  if (!get("SELECT 1 FROM settings WHERE key = '_migr_tab_month'")) {
    for (const c of all("SELECT id, name, sheet_tab, req_month, data_json FROM companies WHERE sheet_tab IS NOT NULL")) {
      const d = JSON.parse(c.data_json || '{}');
      const month = monthOfTab(c.sheet_tab, monthKeyOf(parseSheetDate(d[col])) || c.req_month);
      if (!month || month === c.req_month) continue;
      const key = companyKey(month, c.name);
      if (get('SELECT 1 FROM companies WHERE key = ? AND id <> ?', key, c.id)) continue; // keep the old month rather than clash
      run('UPDATE companies SET req_month = ?, key = ? WHERE id = ?', month, key, c.id);
    }
    run("INSERT INTO settings(key, value) VALUES ('_migr_tab_month', '1') ON CONFLICT(key) DO NOTHING");
  }
  for (const c of all('SELECT id, data_json, first_seen_at FROM companies WHERE req_month IS NULL')) {
    const d = JSON.parse(c.data_json || '{}');
    run('UPDATE companies SET req_month = ? WHERE id = ?', monthKeyOf(parseSheetDate(d[col])) || c.first_seen_at.slice(0, 7), c.id);
  }
  // Older databases keyed companies by name only; now it is month + name, so a company can come back in a later month.
  for (const c of all("SELECT id, name, req_month FROM companies WHERE key NOT LIKE '%|%' AND req_month IS NOT NULL")) {
    try { run('UPDATE companies SET key = ? WHERE id = ?', companyKey(c.req_month, c.name), c.id); } catch { /* same name twice in a month: keep the old key */ }
  }
}

// ---------- rounds ----------
export const ROUND_COUNT = 7;
export const ROUND_STATUSES = ['Yet to Start', 'In Progress', 'Completed'];
export const ROUND_NAMES = ['Resume Shortlisting', 'Telephonic Round', 'Assessment Round', 'Assignment Round', 'Group Discussion', 'Technical Round 1', 'Technical Round 2', 'Manager Round', 'HR Round'];
export const roundCol = {
  name: (n) => `R${n} Name`, date: (n) => `R${n} Date`, status: (n) => `R${n} Status`,
  appeared: (n) => `No of R${n} Appeared`, cleared: (n) => `No of R${n} Cleared`, by: (n) => `R${n} Conducted By`,
  time: (n) => `R${n} Time`, // interview time, e.g. "2:30 PM" (column added the first time a time is saved)
};

/** "2:30 PM", "14:30", "10 am", "10.30 AM", "14:30:00" → "14:30"; anything else → "". */
export function parseTime(v) {
  const m = String(v ?? '').trim().toLowerCase().match(/^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?$/);
  if (!m) return '';
  let h = Number(m[1]);
  const min = Number(m[2] || 0), ap = m[3]?.[0];
  if (min > 59 || h > 23 || (ap && (h < 1 || h > 12))) return '';
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return `${pad(h)}:${pad(min)}`;
}
/** "14:30" → "2:30 PM" */
export const time12 = (t) => {
  if (!/^\d{2}:\d{2}$/.test(t || '')) return '';
  const h = Number(t.slice(0, 2));
  return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? 'AM' : 'PM'}`;
};
const int = (v) => (/^\d+$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null);
const realName = (v) => { const t = String(v ?? '').trim(); return t && !/^n\/?a$/i.test(t) ? t : ''; };

/**
 * The company's rounds from its sheet columns. "Appeared" is not in older rows: then it is estimated from the
 * previous round's cleared count (or "No of Students Applied" for the first round) and marked `estimated`.
 */
export function roundsOf(data) {
  const out = [];
  let prevCleared = int(data['No of Students Applied']);
  for (let n = 1; n <= ROUND_COUNT; n++) {
    const name = realName(data[roundCol.name(n)]);
    if (!name) continue;
    const status = String(data[roundCol.status(n)] || '').trim();
    const d = parseSheetDate(data[roundCol.date(n)]);
    let appeared = int(data[roundCol.appeared(n)]);
    const cleared = int(data[roundCol.cleared(n)]);
    const happened = /complete|progress/i.test(status) || appeared != null || cleared > 0;
    let estimated = false;
    if (appeared == null && happened && prevCleared != null) { appeared = prevCleared; estimated = true; }
    // "0 cleared" on a round still running only means the result is not in yet
    const decided = /complete/i.test(status) || cleared > 0;
    const rejected = decided && appeared != null && cleared != null && cleared <= appeared ? appeared - cleared : null;
    out.push({
      n, name, status, date: d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : '', time: parseTime(data[roundCol.time(n)]),
      appeared, cleared, rejected, estimated, happened, conductedBy: String(data[roundCol.by(n)] || '').trim(),
    });
    if (happened && cleared != null) prevCleared = cleared;
  }
  return out;
}

/**
 * Save round-wise data from the app (ASE, admin or Ops). `rounds`: [{ n, name, date: 'YYYY-MM-DD'|'', time: 'HH:MM'|'', status, appeared, cleared }].
 * Rounds left out are cleared. Returns the rounds whose date or time changed (for the interview alerts).
 */
export function saveRounds(companyId, rounds) {
  const before = roundsOf(companyData(companyId));
  const byN = new Map(rounds.map((r) => [Number(r.n), r]));
  const changedDates = [];
  tx(() => {
    for (let n = 1; n <= ROUND_COUNT; n++) {
      const r = byN.get(n);
      const old = before.find((x) => x.n === n);
      if (!r && !old) continue;
      const name = realName(r?.name);
      const appeared = String(r?.appeared ?? '').trim(), cleared = String(r?.cleared ?? '').trim();
      for (const [k, v] of [['appeared', appeared], ['cleared', cleared]]) {
        if (v && !/^\d+$/.test(v)) throw Object.assign(new Error(`Round ${n}: ${k} must be a whole number`), { status: 400 });
      }
      if (appeared && cleared && Number(cleared) > Number(appeared)) throw Object.assign(new Error(`Round ${n} (${name}): cleared (${cleared}) is more than appeared (${appeared})`), { status: 400 });
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(r?.date || '') ? r.date : '';
      const date = iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';
      const time = iso ? parseTime(r?.time) : '';
      if (r?.time && iso && !time) throw Object.assign(new Error(`Round ${n} (${name}): "${r.time}" is not a time`), { status: 400 });
      const status = ROUND_STATUSES.includes(r?.status) ? r.status : name ? 'Yet to Start' : '';
      const cur = companyData(companyId);
      const set = (col, v) => { if (String(cur[col] ?? '') !== v) setCompanyField(companyId, col, v); };
      set(roundCol.name(n), name);
      set(roundCol.date(n), name ? date : '');
      set(roundCol.time(n), name ? time12(time) : '');
      set(roundCol.status(n), status);
      set(roundCol.appeared(n), name ? appeared : '');
      set(roundCol.cleared(n), name ? cleared : '');
      if (name && iso && (iso !== old?.date || time !== (old?.time || ''))) changedDates.push({ n, name, date: iso, time, moved: !!old?.date });
    }
  });
  return changedDates;
}

// ---------- interviews (round dates) ----------
/** Local date in the team's timezone, `days` from today: 'YYYY-MM-DD'. */
export function isoDay(days = 0, tz = getSettings().timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(Date.now() + days * 864e5)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** Interviews (round dates and drive dates) of active companies between two days, inclusive. Optional: one user's companies. */
export function interviewsBetween(from, to, userId = null) {
  const rows = all(
    `SELECT c.id, c.name, c.data_json,
       (SELECT group_concat(u.name, ', ') FROM company_owners o JOIN users u ON u.id = o.user_id WHERE o.company_id = c.id) AS ase,
       (SELECT json_group_array(o.user_id) FROM company_owners o WHERE o.company_id = c.id) AS owner_ids
     FROM companies c WHERE c.in_sheet = 1 AND c.is_active = 1
       ${userId ? 'AND EXISTS (SELECT 1 FROM company_owners o WHERE o.company_id = c.id AND o.user_id = ?)' : ''}`,
    ...(userId ? [userId] : [])
  );
  const out = [];
  for (const c of rows) {
    const data = JSON.parse(c.data_json || '{}');
    const base = { companyId: c.id, company: c.name, ase: c.ase || '', ownerIds: JSON.parse(c.owner_ids || '[]') };
    for (const r of roundsOf(data)) {
      if (r.date && r.date >= from && r.date <= to && !/complete/i.test(r.status)) out.push({ ...base, n: r.n, round: r.name, date: r.date, time: r.time, status: r.status, conductedBy: r.conductedBy });
    }
    const drive = parseSheetDate(data['Drive Date(if applicable)']);
    const dd = drive && `${drive.y}-${pad(drive.m)}-${pad(drive.d)}`;
    if (dd && dd >= from && dd <= to && !out.some((x) => x.companyId === c.id && x.date === dd)) out.push({ ...base, n: 0, round: 'Hiring drive', date: dd, conductedBy: '' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.company.localeCompare(b.company) || a.n - b.n);
}

// ---------- companies we worked with before ----------
/**
 * Earlier records of the same company: other months in this app and rows of the history sheet(s).
 * Used for the "hired before, check the previous drill-downs" alert.
 */
function pastFor(c, companies, historyRows, s) {
  const previous = companies
    .filter((x) => x.id !== c.id && x.req_month !== c.req_month && sameCompany(x.name, c.name))
    .map((x) => {
      const d = JSON.parse(x.data_json || '{}');
      return { id: x.id, name: x.name, month: x.req_month, status: x.status, std: canonicalStatus(x.status), placed: int(d['No of Students Placed']) || 0,
        ref: d[s.col_ref_doc] || '', drill: d[s.col_drilldown] || '', rsa: d[s.col_rsa] || '' };
    })
    .sort((a, b) => String(b.month).localeCompare(String(a.month)));
  // a history row from the same month is this same requirement listed elsewhere, not an earlier one
  const history = historyRows.filter((h) => sameCompany(h.name, c.name) && monthKeyOf(parseSheetDate(h.date_text)) !== c.req_month);
  const hiredBefore = previous.some((p) => p.std === 'Hired & Closed' || p.placed > 0) || history.some((h) => /hired|selected|placed|offer|joined/i.test(h.status || ''));
  return { previous, history, hiredBefore };
}
const allCompaniesForPast = () => all('SELECT id, name, status, req_month, data_json FROM companies');

export function pastRecords(companyId) {
  const c = get('SELECT id, name, req_month FROM companies WHERE id = ?', companyId);
  if (!c) return { previous: [], history: [], hiredBefore: false };
  const r = pastFor(c, allCompaniesForPast(), all('SELECT * FROM company_history'), getSettings());
  r.history = r.history.map(({ data_json, ...h }) => ({ ...h, data: JSON.parse(data_json || '{}') }));
  r.bank = bankSummary(c.name); // questions asked in earlier interviews (question bank sheet)
  r.questions = r.history.filter((h) => h.questions).length + (r.bank?.questions || 0);
  return r;
}

/** For lists: Map(companyId → 'hired' | 'seen') of companies handled before (in an earlier month or in the history sheets). */
export function pastFlags(companies) {
  const everyone = allCompaniesForPast();
  const hist = all('SELECT name, date_text, status, questions FROM company_history');
  const s = getSettings();
  const inBank = idsWithBank(companies);
  const out = new Map();
  for (const c of companies) {
    const p = pastFor(c, everyone, hist, s);
    if (p.hiredBefore) out.set(c.id, 'hired');
    else if (p.previous.length || p.history.length || inBank.has(c.id)) out.set(c.id, 'seen');
  }
  return out;
}

/** Tell the ASE(s) when a company they now own was handled before, so they read the old drill-downs first. */
export async function notifyRepeat(companyId, userIds) {
  if (!userIds.length) return;
  const { previous, history, hiredBefore, questions, bank } = pastRecords(companyId);
  if (!previous.length && !history.length && !bank) return;
  const c = get('SELECT name FROM companies WHERE id = ?', companyId);
  const when = previous[0]?.month ? monthName(previous[0].month) : history[0]?.date_text || bank?.last || 'earlier';
  const { notify } = await import('./notify.js');
  await notify(userIds, {
    type: 'repeat',
    title: `${hiredBefore ? 'Already hired from us' : 'Repeat company'}: ${c.name}`,
    body: `${hiredBefore ? 'This company hired our students before' : 'The team worked with this company before'} (${when}).${questions ? ` ${questions} previously asked question${questions === 1 ? ' is' : 's are'} on the company page, with a download and a "Generate reference document" button.` : ''} Read the earlier drill-downs before preparing students.`,
    url: `/companies/${companyId}`,
  });
}
const monthName = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
