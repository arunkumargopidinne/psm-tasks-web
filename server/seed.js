import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, run } from './db.js';
import { hashPassword } from './auth.js';

/** Creates the first admin on an empty database. */
export function ensureAdmin() {
  if (get('SELECT 1 FROM users LIMIT 1')) return;
  // on a public site never start with a known password
  if (process.env.VERCEL && (process.env.ADMIN_PASSWORD || '').length < 10) { console.error('Empty database: set ADMIN_PASSWORD (10 characters or more) to create the admin.'); return; }
  const email = process.env.ADMIN_EMAIL || 'admin@example.com';
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  run("INSERT INTO users(name, email, password_hash, role) VALUES (?,?,?,'admin')", process.env.ADMIN_NAME || 'Admin', email, hashPassword(password));
  console.log(`\n  Created admin account: ${email}${process.env.VERCEL ? '' : ` / ${password}`}`);
  if (!process.env.ADMIN_PASSWORD) console.log('  Change this password after first login (or set ADMIN_PASSWORD in .env).\n');
}

/**
 * `npm run seed`: creates an Ops team account and the three ASEs found in the sheet
 * (Vijaya, Rohit, Tejeswar) with placeholder emails, so tasks map immediately.
 * Edit their emails/passwords in the Team screen afterwards.
 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureAdmin();
  const pw = process.env.SEED_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const add = (name, email, role, alias) => {
    if (get('SELECT 1 FROM users WHERE email = ?', email)) return;
    run('INSERT INTO users(name, email, password_hash, role, sheet_alias) VALUES (?,?,?,?,?)', name, email, hashPassword(pw), role, alias);
    console.log(`  + ${(role === 'employee' ? 'ASE' : role).padEnd(6)} ${email} / ${pw}${alias ? `   (sheet name: ${alias})` : ''}`);
  };
  console.log('\nSeeding users:');
  add('Ops Team', 'ops@example.com', 'ops', null);
  for (const n of ['Vijaya', 'Rohit', 'Tejeswar']) add(n, `${n.toLowerCase()}@example.com`, 'employee', n);
  console.log('\nDone. Start the app with `npm start` and click "Sync sheet" on the Companies page.\n');
}
