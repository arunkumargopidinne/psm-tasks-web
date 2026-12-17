import { all, run, getSettings, setSetting, nowIso } from './db.js';
import { assigneeIds, reviewerIds, markReminderSent } from './taskService.js';
import { notify } from './notify.js';
import { syncFromSheet } from './sheets.js';
import { reminderLine } from './pipeline.js';
import { flushSheetQueue, canWriteSheet } from './sheetWriter.js';
import { runInterviewAlerts } from './interviews.js';
import { runAssignmentChecks } from './assignments.js';
import { refreshQuestionBankIfDue } from './questionBank.js';
import { refreshIrpIfDue } from './irp.js';
import { runDayUpdateReminders, flushDayUpdates } from './dayUpdates.js';

export function inQuietHours(s = getSettings()) {
  const start = Number(s.quiet_start), end = Number(s.quiet_end);
  if (Number.isNaN(start) || Number.isNaN(end) || start === end) return false;
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: s.timezone || 'Asia/Kolkata' }).format(new Date()));
  return start > end ? h >= start || h < end : h >= start && h < end;
}

/** Send every due reminder, batched into one message per person. */
export async function runReminders({ force = false } = {}) {
  const s = getSettings();
  if (!force && inQuietHours(s)) return { skipped: 'quiet-hours' };
  const now = nowIso();
  const due = all(
    `SELECT t.*, c.name AS company_name FROM tasks t LEFT JOIN companies c ON c.id = t.company_id
     WHERE t.status IN ('open','submitted') AND t.next_reminder_at IS NOT NULL AND t.next_reminder_at <= ?
     ORDER BY t.kind = 'general', t.due_at IS NULL, t.due_at`, // company workflow steps first
    now
  );
  const pending = new Map(); // uid -> lines (tasks they must complete)
  const review = new Map();  // uid -> lines (tasks they must review)
  const add = (m, uid, line) => m.set(uid, [...(m.get(uid) || []), line]);

  for (const t of due) {
    const label = reminderLine(t, now);
    if (t.status === 'open') {
      const who = assigneeIds(t.id);
      if (!who.length) continue; // unassigned: shown to admins / Ops on the dashboard instead
      who.forEach((u) => add(pending, u, label));
    } else if (s.remind_reviewers === '1') {
      reviewerIds(t.id).forEach((u) => add(review, u, label));
    }
    markReminderSent(t);
  }

  const fmt = (lines) => lines.slice(0, 5).map((l) => `- ${l}`).join('\n') + (lines.length > 5 ? `\n+${lines.length - 5} more` : '');
  for (const [uid, lines] of pending) {
    await notify([uid], {
      type: 'reminder',
      title: lines.length > 1 ? `${lines.length} things need your attention` : 'Reminder',
      body: fmt(lines),
      url: '/tasks?scope=mine',
    });
  }
  for (const [uid, lines] of review) {
    await notify([uid], {
      type: 'review-reminder',
      title: `${lines.length} task${lines.length > 1 ? 's' : ''} waiting for your review`,
      body: fmt(lines),
      url: '/tasks?scope=review',
    });
  }
  return { due: due.length, people: pending.size + review.size };
}

/** Only one copy of the server does the timed work at a time. A copy that stopped half-way is ignored after 6 minutes. */
export function claimTick() {
  const now = Date.now();
  return run(
    `INSERT INTO settings(key, value) VALUES ('_tick_until', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(settings.value AS INTEGER) < ?`,
    String(now + 6 * 60_000), now
  ).changes > 0;
}
export const releaseTick = () => setSetting('_tick_until', '0');

/** Everything that happens by itself: reminders, alerts, sheet sync. Each part looks at the clock to see if it is due. */
export async function tick() {
    try {
      await runReminders();
    } catch (e) {
      console.error('[reminders]', e);
    }
    try {
      await runInterviewAlerts();
    } catch (e) {
      console.error('[interviews]', e.message);
    }
    try {
      await runAssignmentChecks();
    } catch (e) {
      console.error('[assignments]', e.message);
    }
    try {
      await runDayUpdateReminders();
      await flushDayUpdates();
    } catch (e) {
      console.error('[day-updates]', e.message);
    }
    // question bank: read once a day (large sheet), at the same time as the rest so reminders are not held up
    const reads = [refreshQuestionBankIfDue().then((r) => r && console.log(`[question-bank] ${r.ok ? `${r.questions} questions` : r.error}`)).catch((e) => console.error('[question-bank]', e.message)),
    refreshIrpIfDue().then((r) => r && console.log(`[irp] ${r.ok ? `${r.students} students` : r.error}`)).catch((e) => console.error('[irp]', e.message))];
    try {
      const s = getSettings();
      const every = Math.max(1, Number(s.sync_interval_minutes) || 15) * 60_000;
      const last = s.last_sync_at ? Date.parse(s.last_sync_at) : 0;
      if (canWriteSheet()) await flushSheetQueue().catch((e) => console.warn('[sheet-write]', e.message));
      if (s.spreadsheet_id && Date.now() - last >= every) {
        const r = await syncFromSheet();
        console.log(`[sync] ${r.companies} companies, ${r.added} new, ${r.tasksCreated} tasks created`);
      }
    } catch (e) {
      console.error('[sync]', e.message);
      // no internet (the PC just woke up): not a sheet problem, so nothing to show; the next tick tries again in a minute
      if (!/ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|network/i.test(e.message)) {
        setSetting('last_sync_at', nowIso()); // back off until next interval
        setSetting('last_sync_result', JSON.stringify({ error: e.message, at: nowIso() }));
      }
    }
    await Promise.all(reads);
}

let timer;
export function startScheduler() {
  tick();
  timer = setInterval(tick, 60_000);
  return () => clearInterval(timer);
}
