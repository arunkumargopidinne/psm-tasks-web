import { waitUntil } from '@vercel/functions';

/** Running on Vercel: no disk that lasts, no process that stays alive between requests. */
export const CLOUD = !!process.env.VERCEL;

let afterWork = null;
/** Runs after every piece of background work (used to save its changes to the data sheet). */
export function onAfterWork(fn) { afterWork = fn; }

/** Work that goes on after the answer was sent. On Vercel the function must be told to stay alive for it. */
export function later(promise) {
  const p = afterWork ? Promise.resolve(promise).finally(() => afterWork().catch((e) => console.error('[data] save', e.message))) : promise;
  if (CLOUD) waitUntil(p);
  return promise;
}
