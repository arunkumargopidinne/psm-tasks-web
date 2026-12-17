import { waitUntil } from '@vercel/functions';

/** Running on Vercel: no disk that lasts, no process that stays alive between requests. */
export const CLOUD = !!process.env.VERCEL;

/** Work that goes on after the answer was sent. On Vercel the function must be told to stay alive for it. */
export function later(promise) {
  if (CLOUD) waitUntil(promise);
  return promise;
}
