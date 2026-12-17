// Vercel entry: every /api request comes here (see vercel.json).
let app, problem;
if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) problem = 'The database is not connected yet (TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are not set in Vercel).';
else {
  try { app = (await import('../server/app.js')).default; } catch (e) {
    console.error('[start]', e);
    problem = 'The server could not start. See the function log in Vercel.';
  }
}

export default function handler(req, res) {
  if (app) return app(req, res);
  res.statusCode = 503;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: problem }));
}
