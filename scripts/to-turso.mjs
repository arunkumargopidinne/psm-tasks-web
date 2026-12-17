// Copies a PSM Tasks database file into an empty online (Turso) database, and checks that every row arrived.
// Usage: set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env, then: node scripts/to-turso.mjs "<path to app.db>"
// Stop the app on the PC first, so nothing is saved after the copy.
import 'dotenv/config';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import Database from 'libsql';

const src = process.argv[2], url = process.env.TURSO_DATABASE_URL;
if (!src || !fs.existsSync(src)) throw new Error('Give the path of app.db');
if (!url) throw new Error('TURSO_DATABASE_URL is not set');
const from = new DatabaseSync(src, { readOnly: true });
const to = new Database(url, { authToken: process.env.TURSO_AUTH_TOKEN });
const q = (n) => `"${n.replace(/"/g, '""')}"`;
const names = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' AND name NOT LIKE '\\_litestream%' ESCAPE '\\'").all().map((t) => t.name);
if (names(to).length) throw new Error('The online database is not empty. Nothing was changed. Use a new, empty database.');

from.exec('BEGIN'); // one fixed moment in time, also while the app is running
const tables = names(from), sorted = [];
const visit = (t, path = []) => {
  if (sorted.includes(t) || path.includes(t)) return;
  from.prepare(`PRAGMA foreign_key_list(${q(t)})`).all().forEach((f) => f.table !== t && visit(f.table, [...path, t]));
  sorted.push(t);
};
tables.forEach((t) => visit(t)); // a table comes after the tables it points at

for (const t of sorted) {
  to.exec(from.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t).sql);
  const cols = from.prepare(`PRAGMA table_info(${q(t)})`).all().map((c) => c.name);
  const per = Math.max(1, Math.min(200, Math.floor(8000 / cols.length)));
  let part = [], n = 0;
  const flush = () => {
    if (!part.length) return;
    to.prepare(`INSERT INTO ${q(t)} (${cols.map(q).join(',')}) VALUES ${part.map(() => `(${cols.map(() => '?').join(',')})`).join(',')}`)
      .run(...part.flatMap((r) => cols.map((c) => (r[c] instanceof Uint8Array ? Buffer.from(r[c]) : r[c]))));
    n += part.length; part = [];
    if (n % 10000 < per) console.log(`  ${t}: ${n}`);
  };
  for (const r of from.prepare(`SELECT * FROM ${q(t)}`).iterate()) { part.push(r); if (part.length >= per) flush(); }
  flush();
  console.log(`${t}: ${n} rows`);
}
for (const i of from.prepare("SELECT sql FROM sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL").all()) to.exec(i.sql);
for (const s of from.prepare('SELECT name, seq FROM sqlite_sequence').all()) to.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(s.seq, s.name);

const bad = sorted.filter((t) => Number(from.prepare(`SELECT COUNT(*) AS n FROM ${q(t)}`).get().n) !== Number(to.prepare(`SELECT COUNT(*) AS n FROM ${q(t)}`).get().n));
if (bad.length) { console.error(`NOT COMPLETE: ${bad.join(', ')}`); process.exit(1); }
console.log(`Done: ${sorted.length} tables, every row count matches.`);
