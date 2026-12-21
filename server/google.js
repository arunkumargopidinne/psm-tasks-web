import fs from 'node:fs';

/** A Google service account is needed to READ a private sheet and to WRITE anything back to the sheet. */
export const hasServiceAccount = () => !!(process.env.GOOGLE_SERVICE_ACCOUNT_FILE || process.env.GOOGLE_SERVICE_ACCOUNT_JSON);

let client;
export async function serviceAccountClient() {
  if (client !== undefined) return client;
  if (!hasServiceAccount()) return (client = null);
  const { GoogleAuth } = await import('google-auth-library');
  const credentials = loadCredentials();
  // Read + write: share the sheet with the service-account email as **Editor** for write-back to work.
  // Calendar: optional team calendar for interviews (share it with the service-account email: "Make changes to events").
  const auth = new GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/calendar.events'] });
  return (client = await auth.getClient());
}

/** The service account's email (share the sheet / calendar with it). Null when not set up. */
export function serviceAccountEmail() {
  try { return hasServiceAccount() ? loadCredentials().client_email : null; } catch { return null; }
}

/** The key file wins; GOOGLE_SERVICE_ACCOUNT_JSON is used only when it holds a real key (not the "…" example). */
function loadCredentials() {
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const pasted = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  // the first { or last } is easily missed when the key is copied by hand
  const whole = `${pasted.startsWith('{') ? '' : '{'}${pasted}${pasted.endsWith('}') ? '' : '}'}`;
  try {
    const c = JSON.parse(whole);
    if (c.private_key && c.client_email) return c;
  } catch { /* placeholder or broken value */ }
  if (pasted) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not complete. Copy the whole service-account.json again, from the first { to the last }');
  if (process.env.VERCEL) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set in Vercel (or the app was not redeployed after adding it)');
  throw new Error(file ? `Key file "${file}" not found next to .env` : 'GOOGLE_SERVICE_ACCOUNT_JSON is not a valid key');
}

/** Calls the Sheets API for one spreadsheet. `path` starts with '/' or '?' or ':'. */
export async function sheetsApi(spreadsheetId, path, opts = {}) {
  // tests only: a local stand-in for the Sheets API (never set in production)
  const fake = process.env.SHEETS_API_BASE;
  if (fake && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(fake)) {
    const r = await fetch(`${fake}/${encodeURIComponent(spreadsheetId)}${path}`, { method: opts.method || 'GET', headers: { 'content-type': 'application/json' }, body: opts.data ? JSON.stringify(opts.data) : undefined });
    const body = await r.json();
    if (!r.ok) throw new Error(body?.error?.message || `HTTP ${r.status}`);
    return body;
  }
  const c = await serviceAccountClient();
  if (!c) throw new Error('No Google service account configured');
  try {
    const res = await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}${path}`, ...opts });
    return res.data;
  } catch (e) {
    throw new Error(e.response?.data?.error?.message || e.message);
  }
}

/** Calls the Calendar API for one calendar. `path` starts with '/' (e.g. '/events'). */
export async function calendarApi(calendarId, path, opts = {}) {
  const c = await serviceAccountClient();
  if (!c) throw new Error('No Google service account configured');
  try {
    const res = await c.request({ url: `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}${path}`, ...opts });
    return res.data;
  } catch (e) {
    const err = new Error(e.response?.data?.error?.message || e.message);
    err.status = e.response?.status;
    throw err;
  }
}

/** 'Tab name' quoted for A1 ranges. */
export const quoteTab = (tab) => `'${String(tab).replace(/'/g, "''")}'`;

/** 0-based column index + 1-based row, e.g. "C7". */
export function a1(col, row) {
  let s = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return `${s}${row}`;
}
