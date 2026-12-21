// Vercel entry: every /api request comes here (see vercel.json).
// The data is kept in a Google spreadsheet (DATA_SHEET_ID), loaded when this copy of the server starts.
let app, problem;
if (!process.env.DATA_SHEET_ID) problem = 'The data sheet is not connected yet (DATA_SHEET_ID is not set in Vercel).';
else if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON) problem = 'GOOGLE_SERVICE_ACCOUNT_JSON is not set in Vercel.';
else {
  try { app = (await import('../server/app.js')).default; } catch (e) {
    console.error('[start]', e);
    problem = `The server could not start: ${String(e?.message || e).slice(0, 200)}`;
  }
}

export default function handler(req, res) {
  if (app) return app(req, res);
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: problem }));
  // A failed start (for example Google was briefly unreachable) stays failed in this copy: end it, so the next request
  // starts a fresh copy that tries again.
  if (process.env.DATA_SHEET_ID && process.env.GOOGLE_SERVICE_ACCOUNT_JSON) res.on('finish', () => setTimeout(() => process.exit(1), 50));
}
