// Assignment / assessment rounds: how many students must submit and how many did.
// The count is typed in by the ASE / Ops, or read automatically from a responses sheet that Ops shares
// (e.g. the Google Form responses sheet): one row per submission, under a header row.
import { all, get, run, nowIso } from './db.js';
import { readSheetLink } from './sheets.js';
import { staffIds, assigneeIds } from './taskService.js';
import { notify } from './notify.js';
import { completeTask, writeAssessmentColumn, fmtWhen, progressText } from './pipeline.js';

export { progressText };

const RECOUNT_EVERY_MS = 15 * 60_000;
export const isSheetLink = (v) => /docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9_-]{20,}/.test(String(v || ''));

/**
 * Submissions in a responses sheet: rows under the header with anything in them. When there is an email column,
 * each email counts once (students who submitted twice).
 */
export async function countResponses(url) {
  const rows = (await readSheetLink(url)).filter((r) => r.some((c) => String(c ?? '').trim()));
  if (!rows.length) return 0;
  const [header, ...data] = rows;
  const emailCol = header.findIndex((h) => /e-?mail/i.test(String(h)));
  if (emailCol < 0) return data.length;
  const seen = new Set();
  let blank = 0;
  for (const r of data) {
    const e = String(r[emailCol] ?? '').trim().toLowerCase();
    if (e) seen.add(e); else blank++;
  }
  return seen.size + blank;
}

const metaOf = (t) => JSON.parse(t.meta_json || '{}');
const saveMeta = (id, m) => run('UPDATE tasks SET meta_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(m), nowIso(), id);
const labelOf = (t) => `${t.company_name ? `${t.company_name}: ` : ''}${metaOf(t).round || 'Assignment'}`;
const loadTask = (id) => get('SELECT t.*, c.name AS company_name FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE t.id = ?', id);

/** Everyone who must submit has submitted: close the step and tell the ASE(s), admins and Ops. */
async function finishIfAllIn(t, m, by) {
  if (t.status !== 'open' || !(m.expected > 0) || (m.submitted ?? 0) < m.expected) return false;
  completeTask(t.id, by, `All ${m.expected} students submitted${m.source === 'sheet' ? ' (counted from the responses sheet)' : ''}`);
  await notify([...assigneeIds(t.id), ...staffIds()].filter((u) => u !== by), {
    type: 'approved', taskId: t.id, title: `All submitted: ${labelOf(t)}`, body: `${m.submitted} of ${m.expected} students submitted. Reminders have stopped.`,
  });
  return true;
}

/** Update the numbers from the app. `patch`: { expected?, submitted?, sheet? }. Returns the task's new meta. */
export async function setSubmissionCounts(taskId, patch, byUserId) {
  const t = loadTask(taskId);
  if (!t || t.kind !== 'assessment') throw Object.assign(new Error('Not an assignment'), { status: 400 });
  const m = metaOf(t);
  const whole = (v, label) => {
    const s = String(v ?? '').trim();
    if (s === '') return null;
    if (!/^\d+$/.test(s)) throw Object.assign(new Error(`${label} must be a whole number`), { status: 400 });
    return Number(s);
  };
  if (patch.expected !== undefined) m.expected = whole(patch.expected, 'Students who must submit');
  if (patch.submitted !== undefined) { m.submitted = whole(patch.submitted, 'Submitted'); m.source = 'manual'; m.counted_at = nowIso(); }
  if (patch.sheet !== undefined) {
    const sheet = String(patch.sheet || '').trim();
    if (sheet && !isSheetLink(sheet)) throw Object.assign(new Error('The responses sheet must be a Google Sheets link'), { status: 400 });
    m.sheet = sheet;
    delete m.count_error;
  }
  saveMeta(t.id, m);
  if (patch.sheet && m.sheet) await recount(t.id, { force: true });
  const after = loadTask(t.id);
  const am = metaOf(after);
  writeAssessmentColumn(t.company_id);
  await finishIfAllIn(after, am, byUserId);
  return metaOf(loadTask(t.id));
}

/** Read the responses sheet of one assignment (at most every 15 min unless forced). */
export async function recount(taskId, { force = false } = {}) {
  const t = loadTask(taskId);
  const m = metaOf(t);
  if (!t || !m.sheet || t.status !== 'open') return m;
  if (!force && m.counted_at && Date.now() - Date.parse(m.counted_at) < RECOUNT_EVERY_MS) return m;
  try {
    const n = await countResponses(m.sheet);
    const changed = n !== m.submitted;
    Object.assign(m, { submitted: n, source: 'sheet', counted_at: nowIso() });
    delete m.count_error;
    saveMeta(t.id, m);
    if (changed) writeAssessmentColumn(t.company_id);
    await finishIfAllIn(loadTask(t.id), m, null);
  } catch (e) {
    Object.assign(m, { counted_at: nowIso(), count_error: e.message.slice(0, 300) });
    saveMeta(t.id, m);
  }
  return m;
}

/**
 * Every scheduler tick: recount open assignments that have a responses sheet, and when a deadline has just passed,
 * send the ASE(s), admins and Ops the final count once.
 */
export async function runAssignmentChecks() {
  const open = all("SELECT t.*, c.name AS company_name FROM tasks t LEFT JOIN companies c ON c.id = t.company_id WHERE t.kind = 'assessment' AND t.status = 'open'");
  for (const t of open) {
    let m = metaOf(t);
    if (m.sheet) m = await recount(t.id);
    if (t.due_at && Date.parse(t.due_at) <= Date.now() && !m.deadline_told && loadTask(t.id).status === 'open') {
      m.deadline_told = nowIso();
      saveMeta(t.id, m);
      const p = progressText(m);
      await notify([...assigneeIds(t.id), ...staffIds()], {
        type: 'reminder', taskId: t.id,
        title: `Deadline passed: ${labelOf(t)}`,
        body: `${p ? `${p}. ` : ''}The deadline was ${fmtWhen(t.due_at)}. Follow up with the students who have not submitted, then mark it done.`,
      });
    }
  }
}
