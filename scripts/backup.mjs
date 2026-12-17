// Safe copy of the database while the app is running: backups/app-YYYY-MM-DD-HHMM.db (keeps the last 30).
// Usage: node scripts/backup.mjs
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'server', 'data');
const src = path.join(dataDir, 'app.db');
if (!fs.existsSync(src)) { console.log(`No database at ${src}`); process.exit(0); }
const dir = path.join(root, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
const dest = path.join(dir, `app-${stamp}.db`);
if (!fs.existsSync(dest)) new DatabaseSync(src).exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
console.log(`Backup: ${dest}`);
const old = fs.readdirSync(dir).filter((f) => /^app-\d{4}-\d{2}-\d{2}-\d{4}\.db$/.test(f)).sort().slice(0, -30);
for (const f of old) fs.unlinkSync(path.join(dir, f));
