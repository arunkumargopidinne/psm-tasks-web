import { all, get, run, tx, addHours, nowIso } from './db.js';

/** Admins and the Ops team see every company and task; ASEs (role 'employee') see their own. */
export const isStaff = (u) => u && (u.role === 'admin' || u.role === 'ops');
export const staffIds = () => all("SELECT id FROM users WHERE active = 1 AND role IN ('admin','ops')").map((r) => r.id);

export function logActivity(taskId, userId, action, detail = null) {
  run('INSERT INTO activity(task_id, user_id, action, detail) VALUES (?,?,?,?)', taskId, userId, action, detail);
}

export const assigneeIds = (taskId) => all('SELECT user_id FROM task_assignees WHERE task_id = ?', taskId).map((r) => r.user_id);
export const companyOwnerIds = (companyId) =>
  companyId ? all('SELECT user_id FROM company_owners WHERE company_id = ?', companyId).map((r) => r.user_id) : [];

export function setAssignees(taskId, ids) {
  tx(() => {
    run('DELETE FROM task_assignees WHERE task_id = ?', taskId);
    for (const id of new Set(ids)) run('INSERT OR IGNORE INTO task_assignees(task_id, user_id) VALUES (?,?)', taskId, id);
  });
}

/**
 * kind: 'general' (normal task, admin / Ops reviews it) or a company-workflow step that closes itself when done:
 * 'session' (guidance meet / mock interview), 'assessment' (all students must submit), 'rsa' (drill-downs & RSA remarks).
 */
export function createTask({ title, description = '', companyId = null, assignees = [], dueAt = null, reminderHours = 5, createdBy = null, source = 'manual', templateId = null, priority = 'normal', kind = 'general', meta = null, firstReminderAt = null, note = null }) {
  return tx(() => {
    const r = run(
      `INSERT INTO tasks(company_id, title, description, due_at, reminder_interval_hours, next_reminder_at, created_by, source, template_id, priority, kind, meta_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      companyId, title, description, dueAt, reminderHours, firstReminderAt || addHours(reminderHours), createdBy, source, templateId, priority,
      kind, meta ? JSON.stringify(meta) : null
    );
    const id = Number(r.lastInsertRowid);
    setAssignees(id, assignees);
    logActivity(id, createdBy, 'created', note ?? (source === 'template' ? 'Auto-created from sheet sync' : null));
    return id;
  });
}

/** Workflow steps finish without a review; general tasks go to review. */
// Every task closes when its owner marks it done (there is no review step).
export const selfClosing = () => true;

/**
 * Session reminders follow the scheduled time: 1 h before it starts, 2 h after it was due
 * ("did it happen?"), then every interval until it is marked done or rescheduled.
 */
export function sessionNextReminder(whenIso, intervalHours, now = Date.now()) {
  const t = Date.parse(whenIso);
  if (t - 3600_000 > now) return new Date(t - 3600_000).toISOString();
  if (t + 2 * 3600_000 > now) return new Date(t + 2 * 3600_000).toISOString();
  return addHours(intervalHours, now);
}

/** Who approves this task: the admin / Ops person who created it, else every admin. */
export function reviewerIds(taskId) {
  const by = get("SELECT u.id FROM tasks t JOIN users u ON u.id = t.created_by AND u.active = 1 AND u.role IN ('admin','ops') WHERE t.id = ?", taskId);
  if (by) return [by.id];
  return all("SELECT id FROM users WHERE role = 'admin' AND active = 1").map((r) => r.id);
}

/** Who hears about an ASE's updates (RSA saved, session scheduled...): the admins and the Ops team. */
export const reviewersOf = () => staffIds();

/** SQL fragment restricting tasks `t` to those the user can see. Params: [isStaff, uid]. */
export const VISIBLE_SQL = `(? = 1 OR EXISTS (SELECT 1 FROM task_assignees vta WHERE vta.task_id = t.id AND vta.user_id = ?))`;
export const visibleParams = (u) => [isStaff(u) ? 1 : 0, u.id];

export function canViewTask(user, taskId) {
  return !!get(`SELECT 1 FROM tasks t WHERE t.id = ? AND ${VISIBLE_SQL}`, taskId, ...visibleParams(user));
}

export function markReminderSent(task) {
  const next = task.kind === 'session' && task.due_at
    ? sessionNextReminder(task.due_at, task.reminder_interval_hours)
    : addHours(task.reminder_interval_hours);
  run('UPDATE tasks SET last_reminder_at = ?, reminder_count = reminder_count + 1, next_reminder_at = ? WHERE id = ?', nowIso(), next, task.id);
}
