import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(import.meta.dirname, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

/**
 * Two ways to keep the data, with the same functions on top (all, get, run, tx):
 * - normal server: a file on disk (node:sqlite);
 * - Vercel (DATA_SHEET_ID set): an in-memory database loaded from a Google spreadsheet; every change is written back to that
 *   sheet (see sheetStore.js). The question bank lives in a separate in-memory part ("qb") that is filled from its own sheet
 *   and never written to the data sheet.
 */
import * as store from './sheetStore.js';
export const SHEET_DATA = !!store.DATA_SHEET;
const QB = SHEET_DATA ? 'qb.' : '';
async function open() {
  const { DatabaseSync } = await import('node:sqlite');
  if (!SHEET_DATA) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const d = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
    d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    return d;
  }
  const d = new DatabaseSync(':memory:');
  d.exec("ATTACH DATABASE ':memory:' AS qb");
  await store.boot(d, setupSchema);
  return d;
}
export const db = await open();
/** Before a request: pick up what other copies of the server saved (sheet mode only). */
export const refreshDb = (force) => (SHEET_DATA ? store.pull(force) : Promise.resolve());
/** After a request or background job: save this copy's changes to the data sheet (sheet mode only). */
export const saveDb = () => (SHEET_DATA ? store.flush() : Promise.resolve());
export const unsavedChanges = () => SHEET_DATA && store.hasChanges();

// Tables, indexes and one-off fixes are checked at every start (quick, and each step does nothing when already done).
const upToDate = false;

if (!upToDate) {

setupSchema(db);

// Roles are admin, ops (Ops team), mentor and employee (ASE). Until 2026-12 there was a 'manager' role and reviewer / mentor /
// TAC links on each user: 'manager' becomes 'ops' and the links are dropped. The mentor role was added later. SQLite cannot
// change a CHECK, so the table is rebuilt, with foreign keys off while swapping so nothing that points at users is touched.
const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
const hadManagers = usersSql.includes("'manager'");
if (hadManagers || !usersSql.includes("'mentor'")) {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`CREATE TABLE users_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','ops','mentor','employee')),
      sheet_alias TEXT,
      phone TEXT,
      monthly_target INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )`);
    db.exec(`INSERT INTO users_new (id, name, email, password_hash, role, sheet_alias, phone, monthly_target, active, created_at)
      SELECT id, name, email, password_hash, CASE role WHEN 'manager' THEN 'ops' ELSE role END, sheet_alias, phone, monthly_target, active, created_at FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_new RENAME TO users');
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) throw new Error(`roles migration: ${broken.length} broken references`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  if (hadManagers) {
  // seed placeholders: the PSM manager account becomes the Ops team; unused mentor / TAC accounts are switched off
  db.prepare("UPDATE users SET name = 'Ops Team', email = 'ops@example.com' WHERE email = 'manager@example.com' AND NOT EXISTS (SELECT 1 FROM users WHERE email = 'ops@example.com')").run();
  db.prepare("UPDATE users SET active = 0 WHERE email IN ('mentor@example.com','tac@example.com') AND NOT EXISTS (SELECT 1 FROM company_owners o WHERE o.user_id = users.id)").run();
  }
}
// an early read of shifted IRP sheet rows put e-mail addresses in the slot column; they are not needed
db.prepare("UPDATE irp_students SET slot = '' WHERE slot LIKE '%@%'").run();
}

// node:sqlite rejects `undefined` and booleans as parameters — normalise them.
const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
export const all = (sql, ...p) => db.prepare(sql).all(...norm(p));
export const get = (sql, ...p) => db.prepare(sql).get(...norm(p));
export const run = (sql, ...p) => db.prepare(sql).run(...norm(p));

let txDepth = 0;
export function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

export const nowIso = () => new Date().toISOString();
export const addHours = (h, from = Date.now()) => new Date(from + h * 3600_000).toISOString();

// ---------- settings ----------
export const DEFAULT_SETTINGS = {
  spreadsheet_id: process.env.SPREADSHEET_ID || '',
  sheet_tabs: process.env.SHEET_TABS || 'November',
  col_company: 'Company Name',
  col_owner: 'ASE',
  col_status: 'Company Status',
  col_req_date: 'Requirement Communication Date',
  col_training: 'Training status',
  col_assessment: 'Assessment',
  col_rsa: 'PSM - Remarks',            // RSA remarks (short text)
  col_rsa_doc: 'RSA Document',         // link to the RSA document (pasted, or the app's link to an uploaded file)
  col_ref_doc: 'Reference Document',    // link
  col_drilldown: 'Drill Downs',         // link: questions asked in each round
  history_sources: 'Company Details, October, monthly companies', // past companies: tab names in this sheet and/or Google Sheet links
  questions_sheet: '',
  irp_sheet: process.env.IRP_SHEET || '', // IRP students: the combine_Unique_List tab
  day_update_tab: 'Day_updates',        // tracker tab: Date | Company | Round | Update
  day_update_hours: '16,17,18',         // hours (24h) to remind ASEs about missing day updates
  col_confirm_date: 'Confirmation Date', // date a company was confirmed Hired & Closed / Rejected & Closed
  col_profiles: 'No of Profiles Shared', // profiles shared with the company (KPI 4)
  col_relevance: 'Position Relevance',  // Relevant / Irrelevant (position relevant to our students)
  col_exclusive: 'Exclusive for INT OFF', // Yes / No: requirement only for Intensive Offline
  kpi_projections: '{}',                // { "2026-11": { "internal": 40, "external": 10, "externalActual": 0 } }                  // question bank: sheet with one row per question asked (Company Name, Question, Primary Skill, ...)
  notify_sound: 'chime',                // in-app reminder sound (see client/src/alarm.js)
  notify_repeat: '1',                   // repeat the sound until the reminder is closed
  interview_eve_time: '18:00',          // "interviews tomorrow" alert
  interview_day_time: '08:30',          // "interviews today" alert
  interview_before_minutes: '60',       // reminder this long before a timed interview (0 = off)
  slack_webhook: '',
  gchat_webhook: '',
  calendar_id: '',
  closed_statuses: 'Hired & Closed, Rejected & Closed, Drop, Closed and Rejected, Requirement closed',
  sync_interval_minutes: '15',
  default_reminder_hours: '5',
  reminder_options: '2,5,12',
  auto_tasks: '1',
  close_tasks_on_company_close: '1',
  remind_reviewers: '1',
  quiet_start: '21',
  quiet_end: '8',
  timezone: 'Asia/Kolkata',
  last_sync_at: '',
  last_sync_result: '',
};

export function getSettings() {
  const rows = all('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = r.value;
  return s;
}
export function getSetting(key) {
  const r = get('SELECT value FROM settings WHERE key = ?', key);
  return r ? r.value : DEFAULT_SETTINGS[key];
}
export function setSetting(key, value) {
  run(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value == null ? '' : String(value)
  );
}

/** Persisted secret: env var wins, otherwise generated once and stored. */
export function secret(key, gen = () => crypto.randomBytes(48).toString('hex')) {
  const envKey = key.toUpperCase();
  if (process.env[envKey]) return process.env[envKey];
  let v = get('SELECT value FROM settings WHERE key = ?', `_${key}`)?.value;
  if (!v) {
    v = gen();
    setSetting(`_${key}`, v);
  }
  return v;
}

if (!upToDate) {
// Default task templates (auto-created for every new active company found in the sheet)
if (!get('SELECT 1 FROM task_templates LIMIT 1')) {
  const t = [
    ['Conduct guidance meet / training for students', 'Plan and run the company-specific guidance meet or training. Note the date, attendees and material shared.', 5, 3],
    ['Share student profiles with the company', 'Shortlist eligible students and share their profiles. Attach the shared sheet or mail as reference.', 5, 4],
    ['Update round-wise results in the tracker', 'After each round, update applied / cleared / placed counts in the tracker and add remarks.', 12, 10],
  ];
  t.forEach(([title, description, h, d], i) =>
    run('INSERT INTO task_templates(title, description, reminder_interval_hours, due_in_days, sort) VALUES (?,?,?,?,?)', title, description, h, d, i)
  );
}

// The company workflow now creates a "Schedule guidance meet / mock interview" task for every newly
// assigned company, so the old default template would remind people twice. Turn it off once.
if (!get("SELECT 1 FROM settings WHERE key = '_migr_session_template'")) {
  run("UPDATE task_templates SET enabled = 0 WHERE title = 'Conduct guidance meet / training for students'");
  setSetting('_migr_session_template', '1');
}

if (!getSetting('questions_sheet') && process.env.QUESTIONS_SHEET) setSetting('questions_sheet', process.env.QUESTIONS_SHEET);
}

// ---------- tables and columns ----------
// A function (not code at the top), because on Vercel it also runs while the data is loaded from the data sheet: the tables must
// exist before the saved changes are replayed, or changes to a table added after the last snapshot would be dropped.
function setupSchema(d) {
  d.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','ops','mentor','employee')), -- employee = ASE
  sheet_alias TEXT,               -- name(s) used in the sheet "ASE" column, comma separated
  phone TEXT,
  monthly_target INTEGER,         -- placements target per month (KPIs)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,       -- normalised company name
  name TEXT NOT NULL,
  status TEXT,
  owner_raw TEXT,
  unmatched_owners TEXT,          -- owner names in the sheet with no matching user
  is_active INTEGER NOT NULL DEFAULT 1,
  in_sheet INTEGER NOT NULL DEFAULT 1,
  sheet_tab TEXT,
  sheet_row INTEGER,
  data_json TEXT,                 -- every non-empty column of the row
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_synced_at TEXT
);

CREATE TABLE IF NOT EXISTS company_owners (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','approved','cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal',
  due_at TEXT,
  reminder_interval_hours REAL NOT NULL DEFAULT 5,
  next_reminder_at TEXT,
  last_reminder_at TEXT,
  reminder_count INTEGER NOT NULL DEFAULT 0,
  rejection_count INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  template_id INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_status_next ON tasks(status, next_reminder_at);
CREATE INDEX IF NOT EXISTS idx_tasks_company ON tasks(company_id);

CREATE TABLE IF NOT EXISTS task_assignees (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL,
  links_json TEXT NOT NULL DEFAULT '[]',
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','approved','rejected')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  review_comment TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity(task_id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS task_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  reminder_interval_hours REAL NOT NULL DEFAULT 5,
  due_in_days INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Changes made in the app that still have to be written to the Google Sheet.
-- op 'set' = one cell (company row × column); op 'append' = whole new company row.
CREATE TABLE IF NOT EXISTS sheet_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  op TEXT NOT NULL CHECK (op IN ('set','append')),
  col TEXT NOT NULL DEFAULT '',
  value TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, op, col)
);

-- Companies the team worked with before (from the history tab / past drill-down sheets), used to warn the ASE
-- when the same company comes back: "hired before, check the previous drill-downs".
CREATE TABLE IF NOT EXISTS company_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,           -- tab name or sheet link it came from
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,         -- compact name for matching
  date_text TEXT,
  status TEXT,
  ref_doc TEXT,
  drilldowns TEXT,
  rsa TEXT,
  hiring_intel TEXT,
  remarks TEXT
);
CREATE INDEX IF NOT EXISTS idx_history_key ON company_history(name_key);

-- Interview alerts already sent (announcement of a new / moved interview, "starts in 1 hour"), so each goes out once.
CREATE TABLE IF NOT EXISTS interview_alerts (
  key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
);

-- Question bank: every question companies asked before (from the drill-down sheet, one row per question).
CREATE TABLE IF NOT EXISTS ${QB}bank_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  name_key TEXT NOT NULL,         -- compact company name for matching
  question TEXT NOT NULL,
  q_key TEXT NOT NULL,            -- question text folded, to count each question once
  date TEXT, job_id TEXT, role TEXT, tech_stack TEXT, round TEXT, drill_link TEXT,
  qtype TEXT, domain TEXT, skill TEXT, topic TEXT, subtopic TEXT, difficulty TEXT, tab TEXT
);
CREATE INDEX IF NOT EXISTS ${QB}idx_bank_key ON bank_questions(name_key);

-- Reference documents generated in Notion from a company's previous questions.
CREATE TABLE IF NOT EXISTS refdoc_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  step TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  questions INTEGER NOT NULL DEFAULT 0,
  techs TEXT,                     -- JSON: tech sections in the document
  notion_url TEXT,
  provider TEXT,                  -- AI provider / model that wrote it
  error TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);

-- Day updates: one line per company per day on how its rounds went (also the tracker's "Day_updates" tab).
CREATE TABLE IF NOT EXISTS day_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  date TEXT NOT NULL,               -- YYYY-MM-DD
  round TEXT,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','sheet')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  hash TEXT NOT NULL UNIQUE,        -- date + company + round + text, so the same update is stored once
  sheet_written INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_day_updates ON day_updates(date, company_id);

-- Interview events written to the team's Google Calendar (key = companyId-roundNo).
CREATE TABLE IF NOT EXISTS calendar_events (
  key TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  date TEXT NOT NULL,
  hash TEXT NOT NULL
);

-- IRP students (read from the IRP sheet) with what their ASE / mentor tracks in the app.
CREATE TABLE IF NOT EXISTS irp_students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,       -- the sheet's Program UID, else the name
  code TEXT,
  name TEXT NOT NULL,
  mentor_raw TEXT,                -- "Mentors Assigned" in the sheet
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  mocks INTEGER, batch TEXT, timings TEXT, slot TEXT, placed TEXT, sheet_status TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  in_sheet INTEGER NOT NULL DEFAULT 1,
  skills_json TEXT, buckets_json TEXT, -- mock interview levels from the sheet
  track_json TEXT,                -- checklist, readiness, lacking concepts, remarks (app only)
  updated_at TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  synced_at TEXT
);
CREATE TABLE IF NOT EXISTS irp_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES irp_students(id) ON DELETE CASCADE,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Applied',
  round TEXT,                     -- current round, or the one the student was rejected in
  applied_on TEXT NOT NULL,
  concepts_json TEXT,
  remarks TEXT,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_irp_app_student ON irp_applications(student_id);
CREATE INDEX IF NOT EXISTS idx_irp_app_company ON irp_applications(company_id);
-- Every time an ASE / mentor talked to an IRP student. "day" is the local date, for the daily counts.
CREATE TABLE IF NOT EXISTS irp_interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES irp_students(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  how TEXT NOT NULL,
  remarks TEXT
);
CREATE INDEX IF NOT EXISTS idx_irp_inter ON irp_interactions(day, user_id);
CREATE INDEX IF NOT EXISTS idx_irp_inter_student ON irp_interactions(student_id);
CREATE TABLE IF NOT EXISTS irp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES irp_students(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_irp_log ON irp_log(student_id);

-- Students rejected by a closed company (Hired & Closed / Rejected & Closed), and the guidance each was given (app only).
CREATE TABLE IF NOT EXISTS rejected_students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,                      -- student ID
  round TEXT,                     -- round the student was rejected in
  irp_student_id INTEGER REFERENCES irp_students(id) ON DELETE SET NULL, -- same student in the IRP list, when the ID matches
  status TEXT NOT NULL DEFAULT 'Pending', -- Pending | Guided | Not reachable
  guidance TEXT,                  -- what was discussed / what to work on
  guided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  guided_at TEXT,
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_rejected_company ON rejected_students(company_id);

-- External placements, from the "All Placed Students" CSV that Admin / Ops upload (each upload replaces the list).
-- Contact details in that export are not stored.
CREATE TABLE IF NOT EXISTS external_placements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT,
  code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  batch TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  ctc TEXT NOT NULL DEFAULT '',
  lpa REAL,
  ptype TEXT NOT NULL DEFAULT '',
  centre TEXT NOT NULL DEFAULT '',
  placed_raw TEXT NOT NULL DEFAULT '',
  month TEXT NOT NULL,
  month_from TEXT,
  added_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_external_month ON external_placements(month);

-- Files kept on a company, one per kind (kind 'rsa' = the RSA document); a new upload replaces the old file.
CREATE TABLE IF NOT EXISTS company_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id, kind)
);

-- Documents admins upload for the "Ask PSM" assistant to read (text only is kept).
CREATE TABLE IF NOT EXISTS assistant_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  chars INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Files attached to a task when it is created (e.g. the assessment question paper).
CREATE TABLE IF NOT EXISTS task_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER
);
-- Uploaded files when the server has no disk of its own (Vercel)
CREATE TABLE IF NOT EXISTS file_blobs (
  stored_name TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
`);
  // small migrations for databases created by older versions
  const addColumn = (table, col, def) => {
    if (!d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addColumn('tasks', 'kind', "TEXT NOT NULL DEFAULT 'general'"); // general | session | assessment | rsa
  addColumn('tasks', 'meta_json', 'TEXT');                         // session type / assessment link etc.
  addColumn('companies', 'req_month', 'TEXT');                     // YYYY-MM from "Requirement Communication Date"
  addColumn('companies', 'moved_from', 'TEXT');                    // JSON: earlier month keys whose sheet rows are left behind (see moveToConfirmMonth)
  addColumn('users', 'monthly_target', 'INTEGER');                 // placements target per month (KPIs)
  addColumn('company_history', 'questions', 'TEXT');               // previously asked questions (text)
  addColumn('company_history', 'tab', 'TEXT');                     // tab of the history sheet the row came from
  addColumn('company_history', 'data_json', 'TEXT');               // the whole row, every column
}
