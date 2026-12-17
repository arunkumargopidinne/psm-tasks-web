import { Router } from 'express';
import multer from 'multer';
import { all, get, run, tx, nowIso, addHours, getSetting } from '../db.js';
import { storage, removeFile, sendStored, MAX_FILE_MB } from '../files.js';
import { requireRole } from '../auth.js';
import {
  isStaff, staffIds, createTask, setAssignees, assigneeIds, companyOwnerIds, reviewerIds,
  logActivity, canViewTask, VISIBLE_SQL, visibleParams, selfClosing,
} from '../taskService.js';
import { notify } from '../notify.js';
import { completeTask, scheduleSession, SESSION_TYPES } from '../pipeline.js';
import { setSubmissionCounts, recount } from '../assignments.js';

const r = Router();

export const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 10 },
});
/** Uploaded files in the shape the DB stores, plus cleanup() for when the request is rejected. */
export const savedFiles = (req) => ({
  list: (req.files || []).map((f) => ({ original_name: Buffer.from(f.originalname, 'latin1').toString('utf8'), stored_name: f.filename, mime: f.mimetype, size: f.size })),
  cleanup: () => (req.files || []).forEach((f) => removeFile(f.filename)),
});

const TASK_SELECT = `
  SELECT t.*, c.name AS company_name, c.status AS company_status,
    (SELECT json_group_array(json_object('id', u.id, 'name', u.name))
       FROM task_assignees ta JOIN users u ON u.id = ta.user_id WHERE ta.task_id = t.id) AS assignees_json
  FROM tasks t LEFT JOIN companies c ON c.id = t.company_id`;

const shape = (t) => {
  const { assignees_json, meta_json, ...rest } = t;
  return { ...rest, assignees: JSON.parse(assignees_json || '[]'), meta: JSON.parse(meta_json || '{}') };
};

const intervalOk = (h) => Number.isFinite(Number(h)) && Number(h) >= 0.25 && Number(h) <= 24 * 14;

// ---------- list ----------
r.get('/', (req, res) => {
  const u = req.user;
  const where = [VISIBLE_SQL];
  const params = visibleParams(u);
  const { scope, status, assignee, company, q, unassigned } = req.query;
  const now = nowIso();

  if (scope === 'mine') { where.push('EXISTS (SELECT 1 FROM task_assignees m WHERE m.task_id = t.id AND m.user_id = ?)'); params.push(u.id); }
  if (scope === 'review') where.push("t.status = 'submitted'");
  if (status === 'active') where.push("t.status IN ('open','submitted')");
  else if (status === 'overdue') { where.push("t.status = 'open' AND t.due_at IS NOT NULL AND t.due_at < ?"); params.push(now); }
  else if (status) { where.push('t.status = ?'); params.push(status); }
  if (assignee) { where.push('EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.user_id = ?)'); params.push(Number(assignee)); }
  if (company) { where.push('t.company_id = ?'); params.push(Number(company)); }
  if (unassigned === '1') where.push('NOT EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id)');
  if (q) { where.push('(t.title LIKE ? OR c.name LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }

  const rows = all(
    `${TASK_SELECT} WHERE ${where.join(' AND ')}
     ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'submitted' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
              t.kind = 'general', t.due_at IS NULL, t.due_at, t.created_at DESC LIMIT 500`,
    ...params
  );
  res.json(rows.map(shape));
});

// ---------- create ----------
r.post('/', requireRole('admin', 'ops'), async (req, res) => {
  const { title, description, company_id, assignee_ids, due_at, reminder_interval_hours, priority } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Title is required' });
  const hours = reminder_interval_hours ?? Number(getSetting('default_reminder_hours'));
  if (!intervalOk(hours)) return res.status(400).json({ error: 'Reminder interval must be between 15 minutes and 14 days' });
  const companyId = company_id ? Number(company_id) : null;
  if (companyId && !get('SELECT 1 FROM companies WHERE id = ?', companyId)) return res.status(400).json({ error: 'Company not found' });
  // No assignees picked → the company owner(s) from the sheet
  const assignees = Array.isArray(assignee_ids) && assignee_ids.length ? assignee_ids.map(Number) : companyOwnerIds(companyId);

  const id = createTask({
    title: title.trim(), description: description?.trim() || '', companyId, assignees,
    dueAt: due_at ? new Date(due_at).toISOString() : null, reminderHours: Number(hours), createdBy: req.user.id, priority: priority || 'normal',
  });
  const t = shape(get(`${TASK_SELECT} WHERE t.id = ?`, id));
  await notify(assignees.filter((a) => a !== req.user.id), {
    type: 'assigned', taskId: id,
    title: `New task: ${t.title}`,
    body: `${t.company_name ? `${t.company_name} · ` : ''}Assigned by ${req.user.name}${t.due_at ? ` · Due ${new Date(t.due_at).toLocaleDateString('en-IN')}` : ''}. Reminders every ${hours}h until done.`,
  });
  res.status(201).json(t);
});

// ---------- detail ----------
r.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!canViewTask(req.user, id)) return res.status(404).json({ error: 'Task not found' });
  const task = shape(get(`${TASK_SELECT} WHERE t.id = ?`, id));
  const submissions = all(
    `SELECT s.*, u.name AS user_name, rv.name AS reviewer_name FROM submissions s
     LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users rv ON rv.id = s.reviewed_by
     WHERE s.task_id = ? ORDER BY s.created_at DESC`, id
  ).map((s) => ({
    ...s,
    links: JSON.parse(s.links_json || '[]'),
    attachments: all('SELECT id, original_name, mime, size FROM attachments WHERE submission_id = ?', s.id),
  }));
  const activity = all(
    `SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.task_id = ? ORDER BY a.created_at DESC, a.id DESC`, id
  );
  const isAssignee = task.assignees.some((a) => a.id === req.user.id);
  const mgr = isStaff(req.user);
  const canAct = task.status === 'open' && (isAssignee || mgr);
  res.json({
    ...task,
    submissions,
    activity,
    files: all('SELECT id, original_name, mime, size FROM task_files WHERE task_id = ?', id),
    perms: {
      // A session can only be marked done once it has a date; RSA is completed by saving the remarks.
      canSubmit: canAct && task.kind !== 'rsa' && !(task.kind === 'session' && !task.due_at),
      canSchedule: canAct && task.kind === 'session',
      canReview: task.status === 'submitted' && mgr,
      canEdit: mgr,
    },
  });
});

// ---------- update (admin / Ops) ----------
r.patch('/:id', requireRole('admin', 'ops'), async (req, res) => {
  const id = Number(req.params.id);
  const t = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!t) return res.status(404).json({ error: 'Task not found' });
  const b = req.body || {};
  const changes = [];
  let newAssignees = [];

  tx(() => {
    if (b.title !== undefined && b.title.trim() && b.title.trim() !== t.title) { run('UPDATE tasks SET title = ? WHERE id = ?', b.title.trim(), id); changes.push('title'); }
    if (b.description !== undefined) run('UPDATE tasks SET description = ? WHERE id = ?', b.description, id);
    if (b.priority) run('UPDATE tasks SET priority = ? WHERE id = ?', b.priority, id);
    if (b.due_at !== undefined) { run('UPDATE tasks SET due_at = ? WHERE id = ?', b.due_at ? new Date(b.due_at).toISOString() : null, id); changes.push('due date'); }
    if (b.reminder_interval_hours !== undefined && Number(b.reminder_interval_hours) !== t.reminder_interval_hours) {
      if (!intervalOk(b.reminder_interval_hours)) throw Object.assign(new Error('Invalid reminder interval'), { status: 400 });
      const h = Number(b.reminder_interval_hours);
      run('UPDATE tasks SET reminder_interval_hours = ?, next_reminder_at = CASE WHEN status IN (\'open\',\'submitted\') THEN ? ELSE NULL END WHERE id = ?', h, addHours(h), id);
      changes.push(`reminders every ${h}h`);
    }
    if (Array.isArray(b.assignee_ids)) {
      const before = assigneeIds(id);
      const after = b.assignee_ids.map(Number);
      newAssignees = after.filter((a) => !before.includes(a));
      setAssignees(id, after);
      const names = after.map((a) => get('SELECT name FROM users WHERE id = ?', a)?.name).filter(Boolean);
      logActivity(id, req.user.id, 'reassigned', names.join(', ') || 'Unassigned');
    }
    if (b.status === 'cancelled' && t.status !== 'cancelled') {
      run("UPDATE tasks SET status = 'cancelled', next_reminder_at = NULL WHERE id = ?", id);
      logActivity(id, req.user.id, 'cancelled', b.comment || null);
    }
    if (b.status === 'open' && (t.status === 'cancelled' || t.status === 'approved')) {
      run("UPDATE tasks SET status = 'open', completed_at = NULL, approved_by = NULL, next_reminder_at = ? WHERE id = ?", addHours(t.reminder_interval_hours), id);
      logActivity(id, req.user.id, 'reopened', b.comment || null);
    }
    if (changes.length) logActivity(id, req.user.id, 'updated', changes.join(', '));
    run('UPDATE tasks SET updated_at = ? WHERE id = ?', nowIso(), id);
  });

  if (newAssignees.length)
    await notify(newAssignees, { type: 'assigned', taskId: id, title: `Task assigned to you: ${b.title || t.title}`, body: `Assigned by ${req.user.name}` });
  res.json(shape(get(`${TASK_SELECT} WHERE t.id = ?`, id)));
});

r.delete('/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const files = all(
    'SELECT a.stored_name FROM attachments a JOIN submissions s ON s.id = a.submission_id WHERE s.task_id = ? UNION ALL SELECT stored_name FROM task_files WHERE task_id = ?', id, id
  );
  run('DELETE FROM tasks WHERE id = ?', id);
  files.forEach((f) => removeFile(f.stored_name));
  res.json({ ok: true });
});

// ---------- submit completion (assignee) ----------
r.post('/:id/submit', upload.array('files', 10), async (req, res) => {
  const id = Number(req.params.id);
  const cleanup = () => (req.files || []).forEach((f) => removeFile(f.filename));
  const t = get(`${TASK_SELECT} WHERE t.id = ?`, id);
  if (!t || !canViewTask(req.user, id)) { cleanup(); return res.status(404).json({ error: 'Task not found' }); }
  const isAssignee = assigneeIds(id).includes(req.user.id);
  if (!isAssignee && !isStaff(req.user)) { cleanup(); return res.status(403).json({ error: 'Only the assigned owner can submit this task' }); }
  if (t.status !== 'open') { cleanup(); return res.status(400).json({ error: `Task is already ${t.status}` }); }

  if (t.kind === 'rsa') { cleanup(); return res.status(400).json({ error: 'Save the RSA remarks on the company page to finish this' }); }
  if (t.kind === 'session' && !t.due_at) { cleanup(); return res.status(400).json({ error: 'Schedule the session first' }); }
  const notes = String(req.body.notes || '').trim();
  if (!notes) { cleanup(); return res.status(400).json({ error: 'Please describe how the task was completed' }); }
  let links = [];
  try { links = Array.isArray(req.body.links) ? req.body.links : JSON.parse(req.body.links || '[]'); }
  catch { links = String(req.body.links || '').split(/\s+/); }
  links = links.map((l) => String(l).trim()).filter((l) => /^https?:\/\//i.test(l)).slice(0, 20);

  // Training numbers for a guidance meet / mock interview
  if (t.kind === 'session') {
    const attended = String(req.body.attended ?? '').trim(), hrs = String(req.body.hours ?? '').trim();
    if (attended && !/^\d+$/.test(attended)) { cleanup(); return res.status(400).json({ error: 'Students attended must be a whole number' }); }
    if (hrs && !/^\d+(\.\d+)?$/.test(hrs)) { cleanup(); return res.status(400).json({ error: 'Duration must be a number of hours, e.g. 1.5' }); }
    const meta = { ...JSON.parse(t.meta_json || '{}'), ...(attended && { attended: Number(attended) }), ...(hrs && { hours: Number(hrs) }) };
    run('UPDATE tasks SET meta_json = ? WHERE id = ?', JSON.stringify(meta), id);
  }

  const hours = t.reminder_interval_hours;
  const direct = selfClosing(t); // workflow steps (session / assessment) close without a review
  const files = savedFiles(req).list;
  tx(() => {
    const s = run(`INSERT INTO submissions(task_id, user_id, notes, links_json, review_status) VALUES (?,?,?,?,?)`,
      id, req.user.id, notes, JSON.stringify(links), direct ? 'approved' : 'pending');
    for (const f of files)
      run('INSERT INTO attachments(submission_id, original_name, stored_name, mime, size) VALUES (?,?,?,?,?)', s.lastInsertRowid, f.original_name, f.stored_name, f.mime, f.size);
    if (direct) {
      completeTask(id, req.user.id, `${links.length} link(s), ${files.length} file(s)`);
    } else {
      // Reminders now go to the reviewer until they act
      run("UPDATE tasks SET status = 'submitted', next_reminder_at = ?, updated_at = ? WHERE id = ?", addHours(hours), nowIso(), id);
      logActivity(id, req.user.id, 'submitted', `${links.length} link(s), ${files.length} file(s)`);
    }
  });

  const label = `${t.company_name ? `${t.company_name}: ` : ''}${t.title}`;
  const body = `${req.user.name} marked this complete.\n"${notes.slice(0, 160)}${notes.length > 160 ? '…' : ''}"\n${links.length} link(s), ${files.length} file(s) attached.`;
  if (direct) {
    // workflow step (session / assessment): admins and the Ops team hear that it is done
    await notify(staffIds().filter((x) => x !== req.user.id), { type: 'approved', taskId: id, title: `Done: ${label}`, body });
  } else {
    await notify(reviewerIds(id).filter((x) => x !== req.user.id), { type: 'submitted', taskId: id, title: `Review needed: ${label}`, body });
  }
  res.json({ ok: true });
});

// ---------- review (admin / Ops) ----------
r.post('/:id/review', requireRole('admin', 'ops'), async (req, res) => {
  const id = Number(req.params.id);
  const { decision, comment } = req.body || {};
  const t = get(`${TASK_SELECT} WHERE t.id = ?`, id);
  if (!t) return res.status(404).json({ error: 'Task not found' });
  if (t.status !== 'submitted') return res.status(400).json({ error: 'Task is not waiting for review' });
  if (!['approve', 'reject'].includes(decision)) return res.status(400).json({ error: 'Decision must be approve or reject' });
  if (decision === 'reject' && !comment?.trim()) return res.status(400).json({ error: 'Please say what is missing so the owner can fix it' });

  const sub = get("SELECT id FROM submissions WHERE task_id = ? AND review_status = 'pending' ORDER BY created_at DESC LIMIT 1", id);
  const now = nowIso();
  tx(() => {
    if (sub) run('UPDATE submissions SET review_status = ?, reviewed_by = ?, review_comment = ?, reviewed_at = ? WHERE id = ?',
      decision === 'approve' ? 'approved' : 'rejected', req.user.id, comment?.trim() || null, now, sub.id);
    if (decision === 'approve') {
      run("UPDATE tasks SET status = 'approved', completed_at = ?, approved_by = ?, next_reminder_at = NULL, updated_at = ? WHERE id = ?", now, req.user.id, now, id);
      logActivity(id, req.user.id, 'approved', comment?.trim() || null);
    } else {
      // Back to the owner — reminders restart on the task's interval
      run("UPDATE tasks SET status = 'open', rejection_count = rejection_count + 1, next_reminder_at = ?, updated_at = ? WHERE id = ?", addHours(t.reminder_interval_hours), now, id);
      logActivity(id, req.user.id, 'rejected', comment.trim());
    }
  });

  const label = `${t.company_name ? `${t.company_name}: ` : ''}${t.title}`;
  const owners = assigneeIds(id);
  if (decision === 'approve') {
    await notify(owners, { type: 'approved', taskId: id, title: `Approved: ${label}`, body: `${req.user.name} approved your work.${comment ? `\n"${comment}"` : ''}` });
  } else {
    await notify(owners, { type: 'rejected', taskId: id, title: `Changes needed: ${label}`, body: `${req.user.name}: "${comment.trim()}"\nReminders resume every ${t.reminder_interval_hours}h until resubmitted.` });
  }
  res.json({ ok: true });
});

// ---------- schedule / reschedule a guidance meet or mock interview (owner) ----------
r.post('/:id/schedule', async (req, res) => {
  const id = Number(req.params.id);
  const t = get(`${TASK_SELECT} WHERE t.id = ?`, id);
  if (!t || !canViewTask(req.user, id)) return res.status(404).json({ error: 'Task not found' });
  if (t.kind !== 'session' || t.status !== 'open') return res.status(400).json({ error: 'Only open sessions can be scheduled' });
  if (!assigneeIds(id).includes(req.user.id) && !isStaff(req.user)) return res.status(403).json({ error: 'Only the owner can schedule this' });
  const { type, when, how, reason } = req.body || {};
  if (!SESSION_TYPES.includes(type)) return res.status(400).json({ error: 'Pick guidance meet or mock interview' });
  if (!when || Number.isNaN(Date.parse(when))) return res.status(400).json({ error: 'Pick the date and time' });
  if (t.due_at && !String(reason || '').trim()) return res.status(400).json({ error: 'Say why it is being rescheduled' });
  const label = scheduleSession(t, { type, when, how: String(how || '').trim(), reason: String(reason || '').trim() }, req.user.id);

  const co = t.company_name ? `${t.company_name}: ` : '';
  const others = staffIds().filter((x) => x !== req.user.id);
  await notify(others, t.due_at
    ? { type: 'rejected', taskId: id, title: `Rescheduled: ${co}${label}`, body: `${req.user.name}: "${String(reason).trim()}"` }
    : { type: 'scheduled', taskId: id, title: `Scheduled: ${co}${label}`, body: `${req.user.name}${how ? ` · ${how}` : ''}` });
  res.json({ ok: true });
});

// ---------- assignment submissions: how many must submit / have submitted (ASE, admin or Ops) ----------
const canUpdateCounts = (user, t) => isStaff(user) || assigneeIds(t.id).includes(user.id) || companyOwnerIds(t.company_id).includes(user.id);
r.patch('/:id/submissions', async (req, res) => {
  const id = Number(req.params.id);
  const t = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!t || !canViewTask(req.user, id)) return res.status(404).json({ error: 'Task not found' });
  if (t.kind !== 'assessment') return res.status(400).json({ error: 'Only assignments have submissions' });
  if (!canUpdateCounts(req.user, t)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can update this' });
  const b = req.body || {};
  const patch = Object.fromEntries(['expected', 'submitted', 'sheet'].filter((k) => k in b).map((k) => [k, b[k]]));
  const meta = await setSubmissionCounts(id, patch, req.user.id);
  logActivity(id, req.user.id, 'updated', ['expected' in patch && `must submit: ${patch.expected || '-'}`, 'submitted' in patch && `submitted: ${patch.submitted || 0}`, 'sheet' in patch && (patch.sheet ? 'responses sheet linked' : 'responses sheet removed')].filter(Boolean).join(', '));
  res.json({ ok: true, meta, status: get('SELECT status FROM tasks WHERE id = ?', id).status });
});
r.post('/:id/recount', async (req, res) => {
  const id = Number(req.params.id);
  const t = get('SELECT * FROM tasks WHERE id = ?', id);
  if (!t || !canViewTask(req.user, id)) return res.status(404).json({ error: 'Task not found' });
  if (!canUpdateCounts(req.user, t)) return res.status(403).json({ error: 'Only the ASE, an admin or the Ops team can update this' });
  const meta = await recount(id, { force: true });
  res.json({ ok: !meta.count_error, meta, error: meta.count_error || null, status: get('SELECT status FROM tasks WHERE id = ?', id).status });
});

// ---------- nudge now (admin / Ops) ----------
r.post('/:id/remind', requireRole('admin', 'ops'), async (req, res) => {
  const id = Number(req.params.id);
  const t = get(`${TASK_SELECT} WHERE t.id = ?`, id);
  if (!t || t.status !== 'open') return res.status(400).json({ error: 'Only open tasks can be nudged' });
  const owners = assigneeIds(id);
  if (!owners.length) return res.status(400).json({ error: 'Task has no assignee' });
  await notify(owners, { type: 'reminder', taskId: id, title: `Reminder from ${req.user.name}`, body: `${t.company_name ? `${t.company_name}: ` : ''}${t.title}` });
  logActivity(id, req.user.id, 'reminded');
  res.json({ ok: true });
});

export default r;

// ---------- attachment download ----------
export function downloadAttachment(req, res) {
  const a = req.originalUrl.startsWith('/api/task-files/')
    ? get('SELECT * FROM task_files WHERE id = ?', Number(req.params.id))
    : get('SELECT a.*, s.task_id FROM attachments a JOIN submissions s ON s.id = a.submission_id WHERE a.id = ?', Number(req.params.id));
  if (!a || !canViewTask(req.user, a.task_id)) return res.status(404).json({ error: 'File not found' });
  const inline = /^(image\/|application\/pdf)/.test(a.mime || '') && req.query.download !== '1';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (inline) {
    res.type(a.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
    return sendStored(res, a.stored_name);
  }
  sendStored(res, a.stored_name, a.original_name);
}
