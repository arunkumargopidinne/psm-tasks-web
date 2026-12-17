import { Router } from 'express';
import { all, get, run, nowIso, getSettings, setSetting, DEFAULT_SETTINGS } from '../db.js';
import { requireRole } from '../auth.js';
import { isStaff } from '../taskService.js';
import { syncFromSheet, resolveTabs } from '../sheets.js';
import { vapidKeys, testPush, emailEnabled } from '../notify.js';
import { runReminders } from '../scheduler.js';
import { queueStatus } from '../sheetWriter.js';
import { serviceAccountEmail } from '../google.js';
import { syncHistory } from '../sheets.js';
import { syncQuestionBank, bankStatus } from '../questionBank.js';
import { aiStatus } from '../ai.js';
import { listDayUpdates, missingUpdates, readSheetDayUpdates } from '../dayUpdates.js';
import { isoDay } from '../pipeline.js';

const r = Router();

// ================= Sync =================
r.post('/sync', requireRole('admin', 'ops'), async (req, res) => {
  try {
    res.json(await syncFromSheet({ by: req.user.id }));
  } catch (e) {
    setSetting('last_sync_result', JSON.stringify({ error: e.message, at: nowIso() }));
    res.status(502).json({ error: e.message });
  }
});

// ================= Dashboard =================
r.get('/dashboard', (req, res) => {
  const u = req.user;
  const now = nowIso();
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const mine = (extra, ...p) =>
    get(`SELECT COUNT(*) AS n FROM tasks t WHERE EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id AND a.user_id = ?) AND ${extra}`, u.id, ...p).n;
  const out = {
    my: {
      open: mine("t.status = 'open'"),
      overdue: mine("t.status = 'open' AND t.due_at IS NOT NULL AND t.due_at < ?", now),
      submitted: mine("t.status = 'submitted'"),
      doneThisWeek: mine("t.status = 'approved' AND t.completed_at >= ?", weekAgo),
      companies: get('SELECT COUNT(*) AS n FROM company_owners o JOIN companies c ON c.id = o.company_id WHERE o.user_id = ? AND c.is_active = 1 AND c.in_sheet = 1', u.id).n,
    },
  };
  if (isStaff(u)) {
    const n = (sql, ...p) => get(sql, ...p).n;
    out.team = {
      open: n("SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'"),
      awaitingReview: n("SELECT COUNT(*) AS n FROM tasks WHERE status = 'submitted'"),
      overdue: n("SELECT COUNT(*) AS n FROM tasks WHERE status = 'open' AND due_at IS NOT NULL AND due_at < ?", now),
      unassigned: n("SELECT COUNT(*) AS n FROM tasks t WHERE status IN ('open','submitted') AND NOT EXISTS (SELECT 1 FROM task_assignees a WHERE a.task_id = t.id)"),
      doneThisWeek: n("SELECT COUNT(*) AS n FROM tasks WHERE status = 'approved' AND completed_at >= ?", weekAgo),
      activeCompanies: n('SELECT COUNT(*) AS n FROM companies WHERE is_active = 1 AND in_sheet = 1'),
    };
    out.byOwner = all(
      `SELECT u.id, u.name, u.role,
        (SELECT COUNT(*) FROM company_owners o JOIN companies c ON c.id = o.company_id WHERE o.user_id = u.id AND c.is_active = 1 AND c.in_sheet = 1) AS companies,
        COALESCE(SUM(t.status = 'open'), 0) AS open, COALESCE(SUM(t.status = 'submitted'), 0) AS submitted,
        COALESCE(SUM(t.status = 'open' AND t.due_at IS NOT NULL AND t.due_at < ?), 0) AS overdue,
        COALESCE(SUM(t.status = 'approved'), 0) AS approved
       FROM users u LEFT JOIN task_assignees a ON a.user_id = u.id LEFT JOIN tasks t ON t.id = a.task_id
       WHERE u.active = 1
       GROUP BY u.id HAVING companies > 0 OR COUNT(t.id) > 0
       ORDER BY open DESC, u.name`,
      now
    );
    const last = getSettings().last_sync_result;
    out.lastSync = last ? JSON.parse(last) : null;
    out.sheet = queueStatus();
  }
  res.json(out);
});

// ================= Notifications =================
// Notifications saved before the redesign contain emoji and dashes: show them clean.
const tidy = (t) => String(t ?? '').replace(/[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, '').replace(/\s+\u2014\s+/g, ': ').replace(/[ \t]{2,}/g, ' ').replace(/^ +| +$/gm, '');
const clean = (n) => ({ ...n, title: tidy(n.title), body: tidy(n.body) });

r.get('/notifications', (req, res) => {
  const items = all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', req.user.id).map(clean);
  const unread = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', req.user.id).n;
  res.json({ items, unread });
});
// Notification types that trigger the in-app alarm popup (looping sound until closed)
export const ALARM_TYPES = ['reminder', 'review-reminder', 'interview', 'repeat', 'day-update'];

r.get('/notifications/unread', (req, res) => {
  const s = getSettings();
  res.json({
    sound: { name: s.notify_sound, repeat: s.notify_repeat === '1' }, // chosen by the admin for the whole team
    unread: get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', req.user.id).n,
    alerts: all(
      `SELECT id, task_id, type, title, body, url, created_at FROM notifications
       WHERE user_id = ? AND read_at IS NULL AND type IN (${ALARM_TYPES.map(() => '?').join(',')})
       ORDER BY id DESC LIMIT 20`,
      req.user.id, ...ALARM_TYPES
    ).map(clean),
  });
});
r.post('/notifications/read', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : null;
  if (ids?.length) run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, nowIso(), req.user.id, ...ids);
  else run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', nowIso(), req.user.id);
  res.json({ ok: true });
});

// ================= Push =================
r.get('/push/key', (req, res) => res.json({ key: vapidKeys().publicKey }));
r.post('/push/subscribe', (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (!endpoint || !keys?.p256dh || !keys?.auth) return res.status(400).json({ error: 'Invalid subscription' });
  run(
    `INSERT INTO push_subscriptions(user_id, endpoint, keys_json) VALUES (?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys_json = excluded.keys_json`,
    req.user.id, endpoint, JSON.stringify(keys)
  );
  res.json({ ok: true });
});
r.post('/push/unsubscribe', (req, res) => {
  run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', req.body?.endpoint, req.user.id);
  res.json({ ok: true });
});
r.post('/push/test', async (req, res) => {
  await testPush(req.user.id);
  res.json({ ok: true, devices: get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', req.user.id).n });
});

// ================= Settings & templates (admin) =================
const EDITABLE = Object.keys(DEFAULT_SETTINGS).filter((k) => !k.startsWith('last_sync'));

r.get('/settings', (req, res) => {
  const s = getSettings();
  if (req.user.role !== 'admin') return res.json({ reminder_options: s.reminder_options, default_reminder_hours: s.default_reminder_hours });
  const out = Object.fromEntries(EDITABLE.map((k) => [k, s[k]]));
  res.json({
    ...out,
    resolved_tabs: resolveTabs(s.sheet_tabs, s.timezone),
    reminder_options: s.reminder_options,
    email_enabled: emailEnabled(),
    service_account: !!(process.env.GOOGLE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
    sheet: queueStatus(),
    calendar_status: s._calendar_status ? JSON.parse(s._calendar_status) : null,
    history: { companies: get('SELECT COUNT(*) AS n FROM company_history').n, questions: get("SELECT COUNT(*) AS n FROM company_history WHERE questions <> ''").n, at: s._history_synced_at || null, status: JSON.parse(s._history_status || '[]').filter((x) => String(s.history_sources || '').includes(x.source)) },
    service_account_email: serviceAccountEmail(),
    question_bank: bankStatus(),
    ai: aiStatus(),
  });
});
r.put('/settings', requireRole('admin'), (req, res) => {
  for (const k of EDITABLE) if (k in (req.body || {})) setSetting(k, String(req.body[k]).trim());
  res.json({ ok: true });
});
r.post('/history/sync', requireRole('admin', 'ops'), async (req, res) => {
  try { const companies = await syncHistory(); res.json({ companies, status: JSON.parse(getSettings()._history_status || '[]') }); } catch (e) { res.status(502).json({ error: e.message }); }
});
// Day updates: everyone's (admin / Ops) or my companies' (ASE), with the running companies still missing an update that day.
r.get('/day-updates', (req, res) => {
  const iso = (v, d) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : d);
  const to = iso(req.query.to, isoDay(0)), from = iso(req.query.from, to);
  const staff = isStaff(req.user);
  const userId = staff ? Number(req.query.user) || null : req.user.id;
  const missingDay = to;
  const missing = [...missingUpdates(missingDay, userId).entries()].map(([uid, list]) => ({ user: get('SELECT id, name FROM users WHERE id = ?', uid), companies: list }));
  res.json({ from, to, updates: listDayUpdates({ from, to, userId, limit: 1000 }), missing, missingDay });
});
r.post('/day-updates/sync', requireRole('admin', 'ops'), async (req, res) => {
  try { res.json({ added: await readSheetDayUpdates() }); } catch (e) { res.status(502).json({ error: e.message }); }
});
r.post('/question-bank/sync', requireRole('admin', 'ops'), async (req, res) => res.json(await syncQuestionBank()));
r.post('/reminders/run', requireRole('admin'), async (req, res) => res.json(await runReminders({ force: true })));

r.get('/templates', requireRole('admin', 'ops'), (req, res) => res.json(all('SELECT * FROM task_templates ORDER BY sort, id')));
r.post('/templates', requireRole('admin'), (req, res) => {
  const { title, description, reminder_interval_hours = 5, due_in_days = null, enabled = true } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'Title is required' });
  const sort = (get('SELECT MAX(sort) AS m FROM task_templates').m ?? 0) + 1;
  const info = run('INSERT INTO task_templates(title, description, reminder_interval_hours, due_in_days, enabled, sort) VALUES (?,?,?,?,?,?)',
    title.trim(), description || '', Number(reminder_interval_hours), due_in_days ? Number(due_in_days) : null, enabled, sort);
  res.status(201).json(get('SELECT * FROM task_templates WHERE id = ?', info.lastInsertRowid));
});
r.patch('/templates/:id', requireRole('admin'), (req, res) => {
  const t = get('SELECT * FROM task_templates WHERE id = ?', Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'Not found' });
  const b = { ...t, ...req.body };
  run('UPDATE task_templates SET title=?, description=?, reminder_interval_hours=?, due_in_days=?, enabled=? WHERE id=?',
    b.title, b.description, Number(b.reminder_interval_hours), b.due_in_days ? Number(b.due_in_days) : null, b.enabled ? 1 : 0, t.id);
  res.json(get('SELECT * FROM task_templates WHERE id = ?', t.id));
});
r.delete('/templates/:id', requireRole('admin'), (req, res) => {
  run('DELETE FROM task_templates WHERE id = ?', Number(req.params.id));
  res.json({ ok: true });
});

export default r;
