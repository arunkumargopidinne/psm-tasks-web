import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { constants } from 'node:sqlite';
import { sheetsApi } from './google.js';

/**
 * Keeps the app's data in a Google spreadsheet (DATA_SHEET_ID), for hosts without a lasting disk (Vercel).
 *
 * The spreadsheet has four tabs:
 *   _meta              which snapshot tab is the newest
 *   _snap_a, _snap_b   a packed copy of every table (taken in turns, so a half-written copy never replaces a good one)
 *   _log               one row per saved change, in order; never shortened
 * Every running copy of the server loads the newest snapshot and the log rows after it into an in-memory database. Before a
 * save it reads the rows other copies added, and after the save it adds its own row. SQLite's session feature records the
 * changes, so a row holds only what really changed (an update that changes nothing is not recorded).
 */
export const DATA_SHEET = process.env.DATA_SHEET_ID || '';
const META = '_meta', LOG = '_log', SNAPS = ['_snap_a', '_snap_b'];
const LOG_COLS = 200, LAST_COL = 'GR'; // the log tab is created 200 columns wide (a change of up to ~8 MB packed)
const CHUNK = 45000;                       // a cell holds at most 50,000 characters
const PULL_EVERY_MS = +(process.env.DATA_PULL_MS || 5000); // reading pages: look for other copies' changes at most this often
const COMPACT_AFTER = +(process.env.DATA_COMPACT_AFTER || 300);                 // new snapshot once this many log rows came after the last one
const instance = crypto.randomBytes(4).toString('hex');

let db, session = null;
let lastRow = 1;          // last _log row already in this copy (row 1 is the header)
let snapRow = 1;          // log row the newest snapshot includes
let snapTab = SNAPS[0];
let pending = [];         // changesets taken from the session but not yet in the sheet
let stale = false;        // another copy wrote at the same moment: rebuild from the sheet
let lastPull = 0;
let queue = Promise.resolve();
export let ready = false;
let needsCompact = false; // the app added tables / columns the snapshot does not have: write a new snapshot soon

// ---------- helpers ----------
const enc = encodeURIComponent;
const pack = (buf) => zlib.gzipSync(buf).toString('base64');
const unpack = (s) => zlib.gunzipSync(Buffer.from(s, 'base64'));
function chunks(s) { const out = []; for (let i = 0; i < s.length; i += CHUNK) out.push(s.slice(i, i + CHUNK)); return out; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rowOf = (range) => +String(range).match(/![A-Z]+(\d+)/)[1];

/** Sheets API call, tried again when Google asks to slow down or has a short outage. */
async function api(path, opts) {
  for (let i = 0; ; i++) {
    try { return await sheetsApi(DATA_SHEET, path, opts); } catch (e) {
      const again = /quota|rate|exhausted|internal|unavailable|backend|timeout|ECONN|ETIMEDOUT|socket/i.test(e.message);
      if (!again || i >= 4) throw e;
      await sleep(1000 * 2 ** i + Math.random() * 500);
    }
  }
}

/** One at a time inside this copy: reading, writing and rebuilding never overlap. */
function exclusive(fn) { const p = queue.then(fn); queue = p.catch(() => {}); return p; }

function startSession() { session = db.createSession({ db: 'main' }); }
/** Changes made since the last call (null if none); recording goes on. */
function take() {
  if (!session) return null;
  const cs = session.changeset();
  session.close(); startSession();
  return cs.length ? cs : null;
}
const unsaved = () => !!pending.length || !!(session && session.changeset().length);
/** Something to write to the sheet (changes, or a snapshot with the new tables). */
export function hasChanges() { return needsCompact || unsaved(); }

const onConflict = (type) => (type === constants.SQLITE_CHANGESET_DATA || type === constants.SQLITE_CHANGESET_CONFLICT
  ? constants.SQLITE_CHANGESET_REPLACE : constants.SQLITE_CHANGESET_OMIT);
const logChange = (row) => unpack(row.slice(2).join(''));

/**
 * New rows get the next free number. Two copies of the server that add a row at the same moment would pick the same number
 * and one row would replace the other when the logs are merged. So each copy moves its counters ahead by its own random
 * step when it starts and whenever it takes in another copy's changes (numbers are never shown, gaps do no harm).
 * The counter table is not recorded in the change log.
 */
function spreadIds() {
  if (!db.prepare("SELECT 1 AS x FROM main.sqlite_master WHERE name = 'sqlite_sequence'").get()) return;
  const step = db.prepare('UPDATE main.sqlite_sequence SET seq = seq + ? WHERE name = ?');
  for (const { name } of db.prepare('SELECT name FROM main.sqlite_sequence').all()) step.run(1 + crypto.randomInt(10000), name);
}

// ---------- snapshot ----------
const skip = (name) => name === 'bank_questions' || name.startsWith('sqlite_');
const toCell = (v) => (v instanceof Uint8Array ? { $b: Buffer.from(v).toString('base64') } : v);
const fromCell = (v) => (v && typeof v === 'object' && v.$b != null ? Buffer.from(v.$b, 'base64') : v);

/** Every table (except the question bank, which is filled from its own sheet) as one packed text. */
export function snapshotOf(database, logRow) {
  const schema = database.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, rowid").all()
    .filter((r) => !skip(r.tbl_name) && !r.name.startsWith('sqlite_')).map((r) => r.sql);
  const tables = {};
  for (const { name } of database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    if (skip(name)) continue;
    const st = database.prepare(`SELECT * FROM "${name}"`);
    const cols = st.columns().map((c) => c.name);
    tables[name] = { cols, rows: st.all().map((r) => cols.map((c) => toCell(r[c]))) };
  }
  const seq = database.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_sequence'").get()
    ? database.prepare('SELECT name, seq FROM sqlite_sequence').all().map((r) => [r.name, r.seq]) : [];
  return pack(Buffer.from(JSON.stringify({ v: 1, logRow, at: new Date().toISOString(), schema, tables, seq })));
}

function parseSnapshot(cells) {
  const n = +cells[0];
  if (!n || cells.length < n + 1) throw new Error('snapshot incomplete');
  return JSON.parse(unpack(cells.slice(1, n + 1).join('')).toString('utf8'));
}

/**
 * Fills the database from a snapshot and the log rows after it. `first`: the tables do not exist yet; `prepare` then adds the
 * tables and columns of this version of the app BEFORE the log is replayed (a change to a table the snapshot does not have
 * would otherwise be dropped without a word).
 */
function rebuild(snap, logRows, first, prepare) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    if (first) {
      for (const sql of snap.schema) db.exec(sql);
      if (prepare) {
        const shape = () => db.prepare("SELECT name, sql FROM main.sqlite_master WHERE sql IS NOT NULL ORDER BY name").all().map((x) => x.sql).join('\n');
        const before = shape();
        prepare(db);
        if (shape() !== before) needsCompact = true;
      }
    }
    else for (const { name } of db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table'").all()) if (!skip(name) || name === 'sqlite_sequence') db.exec(`DELETE FROM main."${name}"`);
    for (const [name, t] of Object.entries(snap.tables)) {
      if (!t.rows.length) continue;
      const ins = db.prepare(`INSERT INTO main."${name}" (${t.cols.map((c) => `"${c}"`).join(',')}) VALUES (${t.cols.map(() => '?').join(',')})`);
      for (const r of t.rows) ins.run(...r.map(fromCell));
    }
    if (snap.seq.length && db.prepare("SELECT 1 FROM main.sqlite_master WHERE name = 'sqlite_sequence'").get()) {
      db.exec('DELETE FROM main.sqlite_sequence');
      const ins = db.prepare('INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)');
      for (const [n, s] of snap.seq) ins.run(n, s);
    }
    for (const row of logRows) db.applyChangeset(logChange(row), { onConflict });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Reads the newest good snapshot and every log row after it. */
async function readAll() {
  const r = await api(`/values:batchGet?ranges=${enc(`${META}!A1:B3`)}&ranges=${enc(`${SNAPS[0]}!A:A`)}&ranges=${enc(`${SNAPS[1]}!A:A`)}`);
  const [meta, a, b] = r.valueRanges.map((v) => v.values || []);
  const newest = meta.find((x) => x[0] === 'snapshot')?.[1] === SNAPS[1] ? 1 : 0;
  const tabs = [[SNAPS[0], a], [SNAPS[1], b]];
  if (newest) tabs.reverse();
  let snap, tab;
  for (const [name, rows] of tabs) {
    try { snap = parseSnapshot(rows.map((x) => x[0])); tab = name; break; } catch { /* half written: use the other one */ }
  }
  if (!snap) throw new Error('The data sheet has no saved data yet. Run: node scripts/to-sheets.mjs <app.db>');
  const logRows = await readLog(snap.logRow + 1);
  return { snap, tab, logRows };
}

async function readLog(from) {
  try {
    const r = await api(`/values/${enc(`${LOG}!A${from}:${LAST_COL}`)}`);
    return (r.values || []).filter((x) => x.length > 2);
  } catch (e) {
    if (/exceeds grid limits/i.test(e.message)) return []; // asked for rows after the end of the tab: nothing new
    throw e;
  }
}

// ---------- public ----------
/** Loads the data into `database` (empty, in memory). Called once when the server starts. */
export async function boot(database, prepare) {
  db = database;
  const { snap, tab, logRows } = await readAll();
  rebuild(snap, logRows, true, prepare);
  spreadIds();
  snapTab = tab; snapRow = snap.logRow; lastRow = snap.logRow + logRows.length;
  startSession();
  ready = true;
  console.log(`[data] loaded from the data sheet: snapshot at row ${snap.logRow}, ${logRows.length} change(s) after it${needsCompact ? '; new tables or columns, a new snapshot follows' : ''}`);
}

/** Adds this copy's changes to the sheet. */
async function push() {
  const cs = take();
  if (cs) pending.push(cs);
  if (!pending.length) return;
  const at = new Date().toISOString();
  const rows = pending.map((c) => [at, instance, ...chunks(pack(c))]);
  const r = await api(`/values/${enc(`${LOG}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', data: { values: rows } });
  pending = [];
  const start = rowOf(r.updates.updatedRange);
  if (start !== lastRow + 1) stale = true; // another copy added rows we have not applied: rebuild before going on
  lastRow = start + rows.length - 1;
}

/** Loads everything again (after two copies wrote at the same moment). */
async function reload() {
  await push();
  const { snap, tab, logRows } = await readAll();
  if (session) { session.close(); session = null; }
  try { rebuild(snap, logRows, false); spreadIds(); } finally { startSession(); }
  snapTab = tab; snapRow = snap.logRow; lastRow = snap.logRow + logRows.length;
  stale = false;
  console.log('[data] reloaded after a simultaneous change');
}

/** Picks up what other copies saved. `force`: also when it was checked a moment ago (before a save). */
export function pull(force = false) {
  return exclusive(async () => {
    if (stale) return reload();
    if (Date.now() - lastPull < (force ? 1000 : PULL_EVERY_MS)) return;
    const rows = await readLog(lastRow + 1);
    lastPull = Date.now();
    if (!rows.length) return;
    const mine = take();
    if (session) { session.close(); session = null; }
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      for (const row of rows) db.applyChangeset(logChange(row), { onConflict });
      spreadIds();
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); startSession(); }
    lastRow += rows.length;
    if (mine) { pending.push(mine); stale = true; } // ours were made before theirs here, after theirs in the sheet
    if (stale) await reload();
  });
}

/** Saves this copy's changes to the sheet (and rebuilds if another copy wrote at the same moment). */
export function flush() {
  return exclusive(async () => {
    await push();
    if (stale) await reload();
    if ((needsCompact || lastRow - snapRow >= COMPACT_AFTER) && !unsaved()) { await compact(); needsCompact = false; }
  });
}

/** Writes a fresh snapshot, so starting a new copy does not have to replay a long log. */
async function compact() {
  const target = snapTab === SNAPS[0] ? SNAPS[1] : SNAPS[0];
  const parts = chunks(snapshotOf(db, lastRow));
  const row = lastRow;
  await api(`/values/${enc(`${target}!A:A`)}:clear`, { method: 'POST', data: {} });
  await api(`/values/${enc(`${target}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values: [[String(parts.length)], ...parts.map((p) => [p])] } });
  await api(`/values/${enc(`${META}!A1`)}?valueInputOption=RAW`, { method: 'PUT', data: { values: [['snapshot', target], ['log_row', String(row)], ['written', new Date().toISOString()]] } });
  snapTab = target; snapRow = row;
  console.log(`[data] new snapshot in ${target} (log row ${row})`);
}

export const status = () => ({ sheet: !!DATA_SHEET, ready, lastRow, snapRow, pending: pending.length, stale });
export { instance, META, LOG, SNAPS, CHUNK, LOG_COLS };
