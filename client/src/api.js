export const DOWN_TEXT = 'The app is under development. Please try again in a few minutes.';
const unreachable = () => {
  window.dispatchEvent(new Event('psm:unreachable')); // NetBanner checks it and tells everyone when the server is back
  return Object.assign(new Error(navigator.onLine === false ? 'You are offline. Check your internet connection.' : DOWN_TEXT), { offline: true });
};
/** Is the server answering right now? */
export const serverUp = () =>
  fetch('/api/version', { cache: 'no-store', signal: AbortSignal.timeout?.(8000) }).then((r) => r.ok, () => false);

export async function api(path, { method = 'GET', body, form, timeout } = {}) {
  const res = await fetch(`/api${path}`, {
    signal: timeout ? AbortSignal.timeout?.(timeout) : undefined,
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: form || (body ? JSON.stringify(body) : undefined),
  }).catch(() => { throw unreachable(); });
  const data = await res.json().catch(() => ({}));
  // 502-504 without our JSON come from the tunnel in front of a server that is not running
  if ([502, 503, 504].includes(res.status) && !data.error) throw unreachable();
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- formatting ----------
export const fmtDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const fmtDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
export function timeAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  const f = (n, u) => `${Math.floor(n)}${u} ${s < 0 ? 'from now' : 'ago'}`;
  const a = Math.abs(s);
  if (a < 60) return 'just now';
  if (a < 3600) return f(a / 60, 'm');
  if (a < 86400) return f(a / 3600, 'h');
  return f(a / 86400, 'd');
}
export const isOverdue = (t) => t.status === 'open' && t.due_at && new Date(t.due_at) < new Date();
export const hoursLabel = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${+h} h`);

// ---------- push notifications ----------
const b64ToBytes = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
export async function enablePush() {
  if (!pushSupported()) throw new Error(isIos() && !isStandalone() ? 'On iPhone, first tap Share → "Add to Home Screen", then open the app from your home screen.' : 'This browser does not support push notifications.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser/site settings.');
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('/push/key');
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }));
  await api('/push/subscribe', { method: 'POST', body: sub.toJSON() });
  return sub;
}
export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
  await sub.unsubscribe();
}
