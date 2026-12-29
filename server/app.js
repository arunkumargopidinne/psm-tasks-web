import crypto from 'node:crypto';
import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { get, run, refreshDb, saveDb, unsavedChanges, SHEET_DATA } from './db.js';
import { CLOUD, later, onAfterWork } from './cloud.js';
import { requireAuth, issueToken, clearToken, publicUser, checkPassword, hashPassword } from './auth.js';
import usersRouter from './routes/users.js';
import tasksRouter, { downloadAttachment } from './routes/tasks.js';
import miscRouter from './routes/misc.js';
import companiesRouter from './routes/companies.js';
import placementsRouter from './routes/placements.js';
import assistantRouter from './routes/assistant.js';
import { backfillMonths } from './pipeline.js';
import { tick, claimTick, releaseTick } from './scheduler.js';
import { ensureAdmin } from './seed.js';
import { MAX_FILE_MB } from './files.js';
import { ensureQuestionBank } from './questionBank.js';

if (!CLOUD) backfillMonths();
ensureAdmin();

const app = express();
app.use(compression()); // gzip: the app downloads about 4x smaller on mobile data
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
if (CLOUD) app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
if (SHEET_DATA) onAfterWork(saveDb);
if (SHEET_DATA) app.use('/api', async (req, res, next) => {
  // several copies of the server can run at once: start from the newest data, and save changes before answering
  try { await refreshDb(req.method !== 'GET'); } catch (e) { console.error('[data] read', e.message); }
  const qb = ensureQuestionBank(); // a new copy of the server: load the question bank in the background
  if (qb) later(qb);
  const end = res.end;
  res.end = function (...args) {
    if (!unsavedChanges()) return end.apply(this, args);
    saveDb().catch((e) => console.error('[data] save', e.message)).finally(() => end.apply(this, args));
    return this;
  };
  next();
});

// ---------- timer (Vercel) ----------
// Reminders, interview alerts and the sheet sync. A free timer service opens this address every 5 minutes with the header
// "Authorization: Bearer <CRON_SECRET>". It answers at once and does the work after that.
app.all('/api/cron', (req, res) => {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET || ''}`), got = Buffer.from(req.headers.authorization || '');
  if (!process.env.CRON_SECRET || want.length !== got.length || !crypto.timingSafeEqual(want, got)) return res.status(401).json({ error: 'Not allowed' });
  if (!claimTick()) return res.json({ ok: true, skipped: 'already running' });
  later(tick().catch((e) => console.error('[cron]', e)).finally(releaseTick));
  res.status(202).json({ ok: true });
});

// ---------- auth ----------
const attempts = new Map();
app.post('/api/auth/login', (req, res) => {
  const key = `${req.ip}|${String(req.body?.email || '').toLowerCase()}`;
  const a = attempts.get(key) || { n: 0, until: 0 };
  if (a.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const user = get('SELECT * FROM users WHERE email = ? AND active = 1', String(req.body?.email || '').trim());
  if (!user || !checkPassword(String(req.body?.password || ''), user.password_hash)) {
    a.n++;
    if (a.n >= 8) Object.assign(a, { n: 0, until: Date.now() + 10 * 60_000 });
    attempts.set(key, a);
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  attempts.delete(key);
  const token = issueToken(res, user);
  res.json({ user: publicUser(user), token });
});
app.post('/api/auth/logout', (req, res) => { clearToken(res); res.json({ ok: true }); });
app.get('/api/auth/me', requireAuth, (req, res) => res.json(publicUser(req.user)));
app.post('/api/auth/password', requireAuth, (req, res) => {
  const { current, next } = req.body || {};
  if (!checkPassword(String(current || ''), req.user.password_hash)) return res.status(400).json({ error: 'Current password is wrong' });
  if (!next || next.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), req.user.id);
  res.json({ ok: true });
});

// ---------- API ----------
app.use('/api/users', requireAuth, usersRouter);
app.use('/api/tasks', requireAuth, tasksRouter);
app.use('/api/companies', requireAuth, companiesRouter);
app.use('/api/placements', requireAuth, placementsRouter);
app.use('/api/assistant', requireAuth, assistantRouter);
app.get('/api/attachments/:id', requireAuth, downloadAttachment);
app.get('/api/task-files/:id', requireAuth, downloadAttachment);
// Version of the built web app (changes on every `npm run build`): open windows compare it and refresh themselves.
app.get('/api/version', (req, res) => {
  const index = path.join(import.meta.dirname, '..', 'dist', 'index.html');
  let build = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || 'dev').slice(0, 16);
  if (!CLOUD) try { build = crypto.createHash('sha1').update(fs.readFileSync(index)).digest('hex').slice(0, 12); } catch { /* not built */ }
  res.set('Cache-Control', 'no-store').json({ build });
});
app.use('/api', requireAuth, miscRouter);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Android app (Trusted Web Activity) ----------
// The APK opens this site full-screen without a browser bar only when the site vouches for the app here.
// Set ANDROID_PACKAGE (e.g. com.psm.tasks) and ANDROID_SHA256 (the APK signing-key fingerprint) in .env.
app.get('/.well-known/assetlinks.json', (req, res) => {
  const pkg = process.env.ANDROID_PACKAGE, fp = process.env.ANDROID_SHA256;
  res.json(pkg && fp ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fp.split(',').map((x) => x.trim()) },
  }] : []);
});

// ---------- web app (built PWA) ----------
const dist = path.join(import.meta.dirname, '..', 'dist');
if (CLOUD) { /* Vercel serves the built files itself */ } else if (fs.existsSync(dist)) {
  app.use(express.static(dist, {
    setHeaders: (res, file) => {
      if (file.endsWith('sw.js') || file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      // built files have a content hash in their name: a new version gets a new name, so phones may keep them for a year
      else if (/[\\/]assets[\\/]/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(dist, 'index.html')) : next()));
} else {
  app.get('/', (req, res) => res.send('API running. Build the web app with <code>npm run build</code> or use <code>npm run dev</code>.'));
}

// ---------- errors ----------
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File too large (max ${MAX_FILE_MB} MB)` });
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

export default app;
