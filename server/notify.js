import webpush from 'web-push';
import nodemailer from 'nodemailer';
import { all, get, run, secret } from './db.js';

// ---------- Web Push (works on Android, desktop, and iOS 16.4+ when installed to home screen) ----------
let vapid;
export function vapidKeys() {
  if (vapid) return vapid;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    vapid = JSON.parse(secret('vapid_keys', () => JSON.stringify(webpush.generateVAPIDKeys())));
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', vapid.publicKey, vapid.privateKey);
  return vapid;
}

async function sendPush(userId, payload) {
  vapidKeys();
  const subs = all('SELECT * FROM push_subscriptions WHERE user_id = ?', userId);
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys_json) }, JSON.stringify(payload), { TTL: 6 * 3600 });
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
        else console.warn('[push] failed for user', userId, e.statusCode || e.message);
      }
    })
  );
}

// ---------- Email (optional; enabled when SMTP_HOST is set) ----------
let mailer = null;
if (process.env.SMTP_HOST) {
  mailer = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}
export const emailEnabled = () => !!mailer;
// Logins that are not real mailboxes: EMAIL_SKIP=@example.com,someone@host.com (they still get in-app and push alerts)
const skipEmail = (process.env.EMAIL_SKIP || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
const noMailbox = (email) => skipEmail.some((x) => (x.startsWith('@') ? email.toLowerCase().endsWith(x) : email.toLowerCase() === x));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function sendEmail(user, { title, body, url, ics }) {
  if (!mailer || !user?.email || noMailbox(user.email)) return;
  const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
  const link = appUrl && url ? `${appUrl}${url}` : appUrl;
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: user.email,
      subject: title,
      // calendar invite: Gmail / Outlook show "Add to calendar" for it
      ...(ics && { icalEvent: { filename: 'interview.ics', method: 'PUBLISH', content: ics } }),
      text: `${body || ''}\n\n${link}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px">
        <h3 style="margin:0 0 8px">${esc(title)}</h3>
        <p style="white-space:pre-line">${esc(body)}</p>
        ${link ? `<p><a href="${esc(link)}" style="background:#14233d;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none">Open in PSM Tasks</a></p>` : ''}
      </div>`,
    });
  } catch (e) {
    console.warn('[email] failed to', user.email, e.message);
  }
}

/**
 * Notify users through every channel: in-app (always), web push, email.
 * @param {number[]} userIds
 * @param {{title:string, body?:string, type?:string, taskId?:number|null, url?:string, email?:boolean, ics?:string}} n
 * `ics`: an iCalendar event attached to the email (interview invites).
 */
export async function notify(userIds, { title, body = '', type = 'info', taskId = null, url, email = true, ics = null }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  const link = url || (taskId ? `/tasks/${taskId}` : '/notifications');
  await Promise.all(
    ids.map(async (uid) => {
      const user = get('SELECT id, email, active FROM users WHERE id = ?', uid);
      if (!user || !user.active) return;
      run('INSERT INTO notifications(user_id, task_id, type, title, body, url) VALUES (?,?,?,?,?,?)', uid, taskId, type, title, body, link);
      await sendPush(uid, { title, body, url: link, type, tag: taskId ? `task-${taskId}` : type });
      if (email) await sendEmail(user, { title, body, url: link, ics });
    })
  );
}

export async function testPush(userId) {
  await sendPush(userId, { title: 'PSM Tasks', body: 'Push notifications are working on this device.', url: '/notifications' });
}
