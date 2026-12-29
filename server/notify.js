import webpush from 'web-push';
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

/**
 * Notify users: in the app (always) and as a phone / browser notification. No emails are sent.
 * @param {number[]} userIds
 * @param {{title:string, body?:string, type?:string, taskId?:number|null, url?:string}} n
 */
export async function notify(userIds, { title, body = '', type = 'info', taskId = null, url }) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  const link = url || (taskId ? `/tasks/${taskId}` : '/notifications');
  await Promise.all(
    ids.map(async (uid) => {
      const user = get('SELECT id, active FROM users WHERE id = ?', uid);
      if (!user || !user.active) return;
      run('INSERT INTO notifications(user_id, task_id, type, title, body, url) VALUES (?,?,?,?,?,?)', uid, taskId, type, title, body, link);
      await sendPush(uid, { title, body, url: link, type, tag: taskId ? `task-${taskId}` : type });
    })
  );
}

export async function testPush(userId) {
  await sendPush(userId, { title: 'PSM Tasks', body: 'Push notifications are working on this device.', url: '/notifications' });
}
