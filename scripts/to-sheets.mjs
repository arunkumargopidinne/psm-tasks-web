// Copies a PSM Tasks database file into the data spreadsheet (DATA_SHEET_ID) that the Vercel app loads its data from.
//
//   node --env-file=.env scripts/to-sheets.mjs <path to app.db> [--replace] [--keep-push]
//
// The spreadsheet must be shared with the service account as Editor. Tabs _meta, _snap_a, _snap_b and _log are created.
// --replace     the sheet already holds data: throw it away (redeploy the Vercel app afterwards)
// --keep-push   keep the phones' notification sign-ups (by default they are left out, so the laptop app and the
//               Vercel app never both send the same reminder while both are running)
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { sheetsApi } from '../server/google.js';
import { snapshotOf, CHUNK, META, LOG, SNAPS, LOG_COLS } from '../server/sheetStore.js';

const file = process.argv[2];
const replace = process.argv.includes('--replace');
const keepPush = process.argv.includes('--keep-push');
const id = process.env.DATA_SHEET_ID;
if (!file || !fs.existsSync(file)) { console.error('Give the path of an app.db file.'); process.exit(1); }
if (!id) { console.error('DATA_SHEET_ID is not set (put it in .env).'); process.exit(1); }
const enc = encodeURIComponent;

async function main() {
const meta = await sheetsApi(id, '?fields=properties.title,sheets.properties(sheetId,title)');
const have = new Set(meta.sheets.map((s) => s.properties.title));
console.log(`Spreadsheet: ${meta.properties.title}`);

if (have.has(META)) {
  const m = (await sheetsApi(id, `/values/${enc(`${META}!A1:B3`)}`)).values || [];
  if (m.some((r) => r[0] === 'snapshot') && !replace) {
    console.error('This sheet already holds PSM Tasks data. Add --replace to overwrite it (then redeploy the Vercel app).');
    return 1;
  }
}
const add = [META, ...SNAPS, LOG].filter((t) => !have.has(t));
if (add.length) {
  await sheetsApi(id, ':batchUpdate', { method: 'POST', data: { requests: add.map((title) => ({ addSheet: { properties: { title, ...(title === LOG ? { gridProperties: { columnCount: LOG_COLS } } : {}) } } })) } });
  console.log(`Added tabs: ${add.join(', ')}`);
}

// a copy in memory, so the original file is never changed
const src = new DatabaseSync(file, { readOnly: true });
const mem = new DatabaseSync(':memory:');
mem.exec('PRAGMA foreign_keys = OFF');
for (const { sql } of src.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name <> 'bank_questions'").all()) mem.exec(sql);
for (const { sql } of src.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name <> 'bank_questions'").all()) mem.exec(sql);
const counts = {};
for (const { name } of mem.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
  const rows = src.prepare(`SELECT * FROM "${name}"`).all();
  counts[name] = rows.length;
  if (!rows.length) continue;
  const cols = Object.keys(rows[0]);
  const ins = mem.prepare(`INSERT INTO "${name}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const r of rows) ins.run(...cols.map((c) => r[c]));
}
if (src.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) {
  const ins = mem.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)');
  mem.exec('DELETE FROM sqlite_sequence');
  for (const r of src.prepare("SELECT name, seq FROM sqlite_sequence WHERE name <> 'bank_questions'").all()) ins.run(r.name, r.seq);
}
if (!keepPush) { mem.exec('DELETE FROM push_subscriptions'); counts.push_subscriptions = 0; }

// the change log starts again after this copy
await sheetsApi(id, `/values/${enc(`${LOG}!A:ZZ`)}:clear`, { method: 'POST', data: {} });
await sheetsApi(id, `/values/${enc(`${LOG}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values: [['time', 'server copy', 'change (packed)']] } });

const packed = snapshotOf(mem, 1);
const parts = [];
for (let i = 0; i < packed.length; i += CHUNK) parts.push(packed.slice(i, i + CHUNK));
for (const t of SNAPS) await sheetsApi(id, `/values/${enc(`${t}!A:A`)}:clear`, { method: 'POST', data: {} });
await sheetsApi(id, `/values/${enc(`${SNAPS[0]}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values: [[String(parts.length)], ...parts.map((p) => [p])] } });
await sheetsApi(id, `/values/${enc(`${META}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values: [['snapshot', SNAPS[0]], ['log_row', '1'], ['written', new Date().toISOString()]] } });

console.log(`Saved ${Object.values(counts).reduce((a, b) => a + b, 0)} rows (${(packed.length / 1024).toFixed(0)} KB packed, ${parts.length} cell(s)).`);
for (const [t, n] of Object.entries(counts)) if (n) console.log(`  ${t.padEnd(22)} ${n}`);
console.log('Done. The question bank is not copied: each server copy reads it from the question sheet.');
return 0;
}
process.exitCode = await main();
