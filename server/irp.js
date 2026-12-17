// IRP students: read from the IRP sheet (who they are, their mentor and mock interview levels), tracked in the app
// (resume / projects / GitHub / LinkedIn checks, companies applied, rejections, readiness). The sheet is only read.
import { all, get, run, tx, nowIso, getSettings, setSetting } from './db.js';
import { readSheetLink } from './sheets.js';
import { editDistance, compactName, isoDay, ROUND_NAMES } from './pipeline.js';
import { notify } from './notify.js';

// ---------- choices ----------
export const CHECKS = {
  resume: { label: 'Resume', options: ['Not checked', 'In progress', 'Time given', 'Done'] },
  projects: { label: 'Projects', options: ['Not checked', 'In progress', 'Needs changes', 'Done'] },
  github: { label: 'GitHub', options: ['Not checked', 'In progress', 'Needs changes', 'Done'] },
  linkedin: { label: 'LinkedIn', options: ['Not checked', 'In progress', 'Needs update', 'Done'] },
};
export const STACKS = {
  frontend: 'Front end', backend: 'Back end', programming: 'Programming',
  mern: 'Full stack (MERN)', django: 'Full stack (Django)', java: 'Full stack (Java Spring Boot)',
};
export const READY = ['Ready', 'Almost ready', 'Not ready'];
export const CONCEPTS = ['HTML, CSS', 'JavaScript', 'ReactJS', 'Programming', 'DSA', 'OOPs', 'CS Fundamentals', 'SQL', 'MongoDB', 'Node', 'Django', 'SpringBoot', 'AI/ML', 'Projects explanation', 'Communication', 'Self introduction'];
export const APP_STATUSES = ['Applied', 'In process', 'Selected', 'Rejected'];
export const HOW = ['Call', 'Online meet', 'In person', 'Message'];
export const INACTIVE_REASONS = ['Not reachable', 'Health issue', 'Family / personal reason', 'College or exams', 'Got a job elsewhere', 'Not interested', 'Other'];
export const APPLYING = ['Actively applying', 'Not applying'];
/** Morning / afternoon comes from the "IRP SLOT" column: "MORNING - 10:30 AM - 1:30 PM". */
export const SLOTS = { morning: 'Morning', afternoon: 'Afternoon', none: 'Batch not given' };
export const slotKey = (slot) => (/^\s*(morning|afternoon)/i.exec(slot || '')?.[1] || 'none').toLowerCase();
export const slotsOf = (list) => Object.entries(SLOTS).map(([key, name]) => {
  const l = list.filter((s) => !s.removed && s.slotKey === key), hours = /-\s*(.+)$/.exec(l[0]?.slot?.replace(/^\s*\w+\s*/, '') || '')?.[1];
  return { key, n: l.length, label: key !== 'none' && hours ? `${name}, ${hours}` : name };
}).filter((x) => x.n || x.key !== 'none');
export const PROJECT_TYPES = { fullstack: 'Full stack', frontend: 'Front end', backend: 'Back end' };

// ---------- sheet columns ----------
const SKILLS = ['HTML,CSS', 'JavaScript', 'ReactJS', 'Programming', 'DSA', 'OOPs', 'CS Fundamentals', 'MongoDB', 'SQL', 'Node', 'Django', 'SpringBoot', 'AI/ML', 'Communication', 'Presentability', 'Self Introduction'];
// two pairs of headers differ only in capitals / a dot ("Programming" = the mock result, "PROGRAMMING" = the bucket)
const BUCKETS = ['REACT + PROGRAMMING', 'FRONTEND', 'PROGRAMMING', 'PYTHON', 'JAVA', 'BACKEND - Node', 'BACKEND - Django', 'BACKEND - Springboot', 'MERN', 'AI/ML.'];
const txt = (v) => String(v ?? '').trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;
const low = (v) => txt(v).toLowerCase().replace(/\s+/g, ' ');

/** Level (0-3) the mock interviews give for each stack, from the sheet's bucket columns. null = no mock yet. */
export function mockLevels(b) {
  const n = (k) => { const m = /^L(\d)/i.exec(b[k] || ''); return m ? Number(m[1]) : null; };
  const both = (x, y) => (x == null || y == null ? null : Math.min(x, y));
  const backs = [n('BACKEND - Node'), n('BACKEND - Django'), n('BACKEND - Springboot')].filter((x) => x != null);
  return {
    frontend: n('FRONTEND'), backend: backs.length ? Math.max(...backs) : null, programming: n('PROGRAMMING'),
    mern: n('MERN'), django: both(n('FRONTEND'), n('BACKEND - Django')), java: both(n('FRONTEND'), n('BACKEND - Springboot')),
  };
}

// ---------- mentor name in the sheet -> account ----------
const nameMap = () => JSON.parse(getSettings()._irp_names || '{}');
/** Exact sheet name / full name / first name, else the one clearly closest spelling ("Vijay" = Vijaya). */
export function resolveMentor(raw, users, map = nameMap()) {
  const t = low(raw);
  if (!t) return null;
  if (map[t] && users.some((u) => u.id === map[t])) return map[t];
  const names = users.map((u) => ({ id: u.id, names: [...txt(u.sheet_alias).split(',').map(low), low(u.name), low(u.name).split(' ')[0]].filter(Boolean) }));
  const exact = names.filter((u) => u.names.includes(t));
  if (exact.length) return exact.length === 1 ? exact[0].id : null;
  if (t.length < 5) return null;
  const near = names.map((u) => ({ id: u.id, d: Math.min(...u.names.map((n) => editDistance(n, t))) })).filter((u) => u.d <= 2).sort((a, b) => a.d - b.d);
  return near.length && (near.length === 1 || near[0].d < near[1].d) ? near[0].id : null;
}
const mentorUsers = () => all("SELECT id, name, sheet_alias FROM users WHERE active = 1 AND role IN ('employee','mentor')");

/** An admin picked who a name in the sheet is. */
export function setMentorName(raw, userId) {
  setSetting('_irp_names', JSON.stringify({ ...nameMap(), [low(raw)]: Number(userId) }));
  assignMentors();
}
/** Link every student to the account of the mentor named in the sheet. Returns Map(userId -> new student names). */
export function assignMentors() {
  const users = mentorUsers(), map = nameMap(), added = new Map();
  for (const st of all('SELECT id, name, mentor_raw, owner_id FROM irp_students')) {
    const owner = resolveMentor(st.mentor_raw, users, map);
    if (owner === (st.owner_id ?? null)) continue;
    run('UPDATE irp_students SET owner_id = ? WHERE id = ?', owner, st.id);
    if (owner) added.set(owner, [...(added.get(owner) || []), st.name]);
  }
  return added;
}

// ---------- sync ----------
let running = null;
export const syncIrp = () => (running ||= doSync().finally(() => (running = null)));

async function doSync() {
  const status = { at: nowIso() };
  try {
    const link = getSettings().irp_sheet;
    if (!link) throw new Error('No IRP sheet link in Settings');
    const rows = await readSheetLink(link);
    const header = (rows[0] || []).map(txt);
    const col = (name) => { const i = header.indexOf(name); return i >= 0 ? i : header.findIndex((h) => h.toLowerCase() === name.toLowerCase()); };
    const c = {
      name: col('ID - Student Name'), mentor: col('Mentors Assigned'), uid: col('Program UID'), mocks: col('Interaction Count'), batch: col('Batch Details'),
      timings: col('Batch Timings'), slot: col('IRP SLOT'), through: col('Placed Through'), org: col('Placed Organisation'), status: col('status'),
    };
    if (c.name < 0 || c.mentor < 0) throw new Error('The sheet tab needs the columns "ID - Student Name" and "Mentors Assigned"');
    const at = (r, i) => (i >= 0 ? txt(r[i]) : '');
    const pick = (r, names) => Object.fromEntries(names.map((n) => [n, at(r, col(n))]).filter(([, v]) => v));
    const first = !get('SELECT 1 FROM irp_students LIMIT 1');
    const seen = new Set();
    let added = 0;
    const newOwners = tx(() => {
      for (const r of rows.slice(1)) {
        let label = at(r, c.name), uid = at(r, c.uid);
        // some rows are pasted one column off: the ID in the name column, the name under Interaction Count, an email under Program UID
        if (UUID.test(label)) { uid = label; label = /[a-z]/i.test(at(r, c.mocks)) ? at(r, c.mocks) : ''; }
        else if (uid.includes('@')) uid = '';
        const key = uid || (label ? `name:${low(label)}` : '');
        if (!key || seen.has(key)) continue;
        if (!uid && !at(r, c.mentor) && !/^[A-Z]\w{4,}\s*-/.test(label)) continue; // a heading between the rows ("Online Pool"), not a student
        seen.add(key);
        const m = label.match(/^([A-Z]\w{4,})\s*-\s*(.+)$/);
        const f = {
          code: m ? m[1] : '',
          name: !label ? `Name missing (${uid.slice(0, 8)})` : m ? m[2].trim() : label,
          mentor_raw: at(r, c.mentor), mocks: Number(at(r, c.mocks)) || 0, batch: at(r, c.batch), timings: at(r, c.timings), slot: at(r, c.slot),
          placed: [at(r, c.org), at(r, c.through)].filter(Boolean).join(' · '), sheet_status: at(r, c.status),
          removed: /removed/i.test(at(r, c.status)) ? 1 : 0,
          skills_json: JSON.stringify(pick(r, SKILLS)), buckets_json: JSON.stringify(pick(r, BUCKETS)), in_sheet: 1, synced_at: status.at,
        };
        const cols = Object.keys(f);
        const old = get('SELECT id FROM irp_students WHERE key = ?', key);
        if (old) run(`UPDATE irp_students SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(f), old.id);
        else {
          run(`INSERT INTO irp_students(key, ${cols.join(', ')}) VALUES (?${', ?'.repeat(cols.length)})`, key, ...Object.values(f));
          added++;
        }
      }
      if (!seen.size) throw new Error('No students found in the sheet tab');
      // no longer in the sheet: hidden, with everything that was tracked kept
      for (const st of all('SELECT id, key FROM irp_students WHERE in_sheet = 1')) if (!seen.has(st.key)) run('UPDATE irp_students SET in_sheet = 0 WHERE id = ?', st.id);
      return assignMentors();
    });
    if (!first) {
      for (const [uid, names] of newOwners) {
        await notify([uid], { type: 'assigned', title: `${names.length} IRP student${names.length > 1 ? 's' : ''} assigned to you`, body: names.slice(0, 6).join(', ') + (names.length > 6 ? ` +${names.length - 6} more` : ''), url: '/irp', email: false });
      }
    }
    Object.assign(status, { ok: true, students: seen.size, added });
  } catch (e) {
    Object.assign(status, { ok: false, error: e.message });
  }
  setSetting('_irp_status', JSON.stringify(status));
  return status;
}
export const irpStatus = () => JSON.parse(getSettings()._irp_status || '{}');
/** Once an hour; after a failed read, again after 15 minutes. */
export async function refreshIrpIfDue() {
  if (!getSettings().irp_sheet) return null;
  const st = irpStatus();
  if (st.at && Date.now() - Date.parse(st.at) < (st.ok ? 60 : /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONN|network/i.test(st.error || '') ? 1 : 15) * 60_000) return null;
  return syncIrp();
}

// ---------- reading ----------
const EMPTY_TRACK = { resume: {}, projects: {}, github: {}, linkedin: {}, ready: {}, lacking: [], remarks: '' };
/** placement: In preparation until marked Placed (here or in the sheet). classes: Active until marked Inactive, with a reason. applying: not set until someone says so. */
export function trackOf(st) {
  const t = { ...EMPTY_TRACK, ...JSON.parse(st.track_json || '{}') };
  t.placement ||= st.placed ? { status: 'Placed', company: st.placed, on: '' } : { status: 'In preparation' };
  t.classes ||= { status: 'Active' };
  t.applying ||= { status: '' };
  return t;
}
export const interactionsOf = (studentId) =>
  all('SELECT i.id, i.at, i.day, i.how, i.remarks, i.user_id, u.name AS by_name FROM irp_interactions i LEFT JOIN users u ON u.id = i.user_id WHERE i.student_id = ? ORDER BY i.at DESC LIMIT 60', studentId);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

const APP_SQL = `SELECT a.*, COALESCE(c.name, a.company_name) AS company, c.req_month AS company_month, u.name AS updated_by_name
  FROM irp_applications a LEFT JOIN companies c ON c.id = a.company_id LEFT JOIN users u ON u.id = a.updated_by`;
const appOf = ({ concepts_json, ...a }) => ({ ...a, concepts: JSON.parse(concepts_json || '[]') });
export const applicationsOf = (studentId) => all(`${APP_SQL} WHERE a.student_id = ? ORDER BY a.applied_on DESC, a.id DESC`, studentId).map(appOf);
export const companyApplications = (companyId) =>
  all(
    `SELECT x.*, s.name AS student, s.code, s.owner_id, o.name AS owner FROM (${APP_SQL} WHERE a.company_id = ?) x
     JOIN irp_students s ON s.id = x.student_id LEFT JOIN users o ON o.id = s.owner_id ORDER BY s.name`, companyId
  ).map(appOf);

/** Students with their tracking and applications. userId: only this ASE's / mentor's students. */
export function listStudents({ userId = null } = {}) {
  const apps = new Map();
  for (const a of all(APP_SQL).map(appOf)) apps.set(a.student_id, [...(apps.get(a.student_id) || []), a]);
  const today = isoDay(0), timeZone = getSettings().timezone || 'Asia/Kolkata';
  const dayOf = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone }) : '');
  const rows = all(
    `SELECT s.*, u.name AS owner FROM irp_students s LEFT JOIN users u ON u.id = s.owner_id
     WHERE s.in_sheet = 1 ${userId ? 'AND s.owner_id = ?' : ''} ORDER BY s.name`, ...(userId ? [userId] : [])
  );
  const twice = new Set(all("SELECT code FROM irp_students WHERE in_sheet = 1 AND code <> '' GROUP BY code HAVING COUNT(*) > 1").map((x) => x.code));
  const talks = new Map(all('SELECT student_id, COUNT(*) AS n, MAX(at) AS last, MAX(day) AS day FROM irp_interactions GROUP BY student_id').map((x) => [x.student_id, x]));
  return rows.map((s) => {
    const t = trackOf(s), talk = talks.get(s.id);
    return {
      id: s.id, code: s.code, name: s.name, owner_id: s.owner_id, owner: s.owner, mentor_raw: s.mentor_raw, batch: s.batch, slot: s.slot, slotKey: slotKey(s.slot), mocks: s.mocks,
      placed: s.placed, removed: !!s.removed, sheet_status: s.sheet_status, twice: twice.has(s.code), updated_at: s.updated_at, updatedToday: dayOf(s.updated_at) === today,
      checks: Object.fromEntries(Object.keys(CHECKS).map((k) => [k, t[k].status || 'Not checked'])),
      placement: t.placement, classes: t.classes, applying: t.applying,
      // followed up every day until placed; gap = days since the last interaction (null = never)
      followUp: !s.removed && t.placement.status !== 'Placed', talks: talk?.n || 0, lastTalk: talk?.last || null, talkedToday: talk?.day === today, gap: talk ? daysBetween(talk.day, today) : null,
      ready: t.ready, lacking: t.lacking, mock: mockLevels(JSON.parse(s.buckets_json || '{}')),
      apps: (apps.get(s.id) || []).map((a) => ({ company: a.company, company_id: a.company_id, status: a.status, round: a.round, concepts: a.concepts, remarks: a.remarks })),
    };
  });
}

const tally = (items) => Object.entries(items.reduce((m, k) => ((m[k] = (m[k] || 0) + 1), m), {})).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
/** Counts over a list of students (admins: everyone; an ASE / mentor: their own). Removed students are left out. */
export function summaryOf(list) {
  const l = list.filter((s) => !s.removed);
  const follow = l.filter((s) => s.followUp), inactive = l.filter((s) => s.classes.status === 'Inactive');
  const apps = l.flatMap((s) => s.apps), rejected = apps.filter((a) => a.status === 'Rejected');
  return {
    followUp: follow.length, talkedToday: follow.filter((s) => s.talkedToday).length, gap3: follow.filter((s) => s.gap == null || s.gap >= 3).length,
    applying: follow.filter((s) => s.applying.status === 'Actively applying').length, notApplying: follow.filter((s) => s.applying.status === 'Not applying').length, applyingUnset: follow.filter((s) => !s.applying.status).length,
    placed: l.length - follow.length, inactive: inactive.length, inactiveReasons: tally(inactive.map((s) => s.classes.reason)),
    students: l.length, updatedToday: l.filter((s) => s.updatedToday).length, neverUpdated: l.filter((s) => !s.updated_at).length,
    readyAny: l.filter((s) => Object.values(s.ready).includes('Ready')).length,
    checks: Object.fromEntries(Object.entries(CHECKS).map(([k, c]) => [k, Object.fromEntries(c.options.map((o) => [o, l.filter((s) => s.checks[k] === o).length]))])),
    ready: Object.keys(STACKS).map((k) => ({
      key: k, label: STACKS[k], ...Object.fromEntries(READY.map((r) => [r, l.filter((s) => s.ready[k] === r).length])),
      unset: l.filter((s) => !s.ready[k]).length, l3: l.filter((s) => s.mock[k] === 3).length, l2: l.filter((s) => s.mock[k] === 2).length,
    })),
    applications: apps.length, applied: l.filter((s) => s.apps.length).length, companies: new Set(apps.map((a) => a.company_id || compactName(a.company))).size,
    selected: apps.filter((a) => a.status === 'Selected').length, rejected: rejected.length,
    rejectRounds: tally(rejected.map((a) => a.round || 'Round not given')), rejectConcepts: tally(rejected.flatMap((a) => a.concepts)), lacking: tally(l.flatMap((s) => s.lacking)),
  };
}
/**
 * Interactions per ASE / mentor on one day, with the 6 days before it. A student counts once a day, however many times
 * they were contacted. `pending`: their students still in preparation whom nobody contacted that day.
 */
export function dailyReport(day, userId = null, slot = '') {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(day) - (6 - i) * 864e5).toISOString().slice(0, 10));
  const inSlot = (s) => !slot || slotKey(s.slot) === slot;
  const students = listStudents({ userId }).filter((s) => !s.removed && inSlot(s));
  const rows = all(
    `SELECT i.*, s.name AS student, s.code, s.slot, u.name AS by_name FROM irp_interactions i JOIN irp_students s ON s.id = i.student_id LEFT JOIN users u ON u.id = i.user_id
     WHERE i.day BETWEEN ? AND ? ORDER BY i.at`, days[0], day
  ).filter(inSlot).filter((x) => !userId || x.user_id === userId || students.some((s) => s.id === x.student_id));
  const talked = new Set(rows.filter((x) => x.day === day).map((x) => x.student_id));
  const people = new Map(students.filter((s) => s.owner_id).map((s) => [s.owner_id, s.owner]));
  rows.filter((x) => x.user_id && (!userId || x.user_id === userId)).forEach((x) => people.set(x.user_id, x.by_name));
  return {
    day, days,
    people: [...people].map(([id, name]) => {
      const mine = rows.filter((x) => x.user_id === id), own = students.filter((s) => s.owner_id === id && s.followUp);
      const list = mine.filter((x) => x.day === day);
      return {
        id, name, followUp: own.length, counts: days.map((d) => new Set(mine.filter((x) => x.day === d).map((x) => x.student_id)).size),
        done: new Set(list.map((x) => x.student_id)).size, first: list[0]?.at || null, last: list.at(-1)?.at || null,
        list: list.map((x) => ({ id: x.id, student_id: x.student_id, student: x.student, code: x.code, at: x.at, how: x.how, remarks: x.remarks })),
        pending: own.filter((s) => !talked.has(s.id)).map((s) => ({ id: s.id, name: s.name, code: s.code, gap: s.gap, inactive: s.classes.status === 'Inactive' })),
      };
    }).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
export const choices = () => ({ how: HOW, applying: APPLYING, inactiveReasons: INACTIVE_REASONS, checks: CHECKS, stacks: STACKS, ready: READY, concepts: CONCEPTS, appStatuses: APP_STATUSES, rounds: ROUND_NAMES, projectTypes: PROJECT_TYPES });

// ---------- changes ----------
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const note = (studentId, userId, text) => run('INSERT INTO irp_log(student_id, user_id, text) VALUES (?,?,?)', studentId, userId, text);
const touch = (studentId, userId) => run('UPDATE irp_students SET updated_at = ?, updated_by = ? WHERE id = ?', nowIso(), userId, studentId);
const words = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => txt(x).slice(0, 60)).filter(Boolean))].slice(0, 30);

/** Save the parts of the checklist / readiness that were sent, and write down what changed. */
export function saveTrack(st, b, userId) {
  const t = trackOf(st), log = [];
  for (const [k, c] of Object.entries(CHECKS)) {
    const x = b[k];
    if (!x) continue;
    const n = { ...t[k] };
    if (x.status !== undefined) {
      if (!c.options.includes(x.status)) throw bad(`Unknown ${c.label} status`);
      if (x.status !== (n.status || 'Not checked')) log.push(`${c.label}: ${x.status}`);
      n.status = x.status;
    }
    if (x.remarks !== undefined) {
      const v = txt(x.remarks).slice(0, 1000);
      if (v !== (n.remarks || '')) log.push(`${c.label} remarks: ${v || 'cleared'}`);
      n.remarks = v;
    }
    if (x.link !== undefined) {
      const v = txt(x.link).slice(0, 500);
      if (v && !/^https?:\/\/\S+$/i.test(v)) throw bad(`${c.label}: the link must start with https://`);
      n.link = v;
    }
    if (k === 'resume' && x.until !== undefined) {
      if (x.until && !/^\d{4}-\d{2}-\d{2}$/.test(x.until)) throw bad('Pick a valid date');
      if (x.until && x.until !== n.until) log.push(`Resume: time given until ${x.until.split('-').reverse().join('/')}`);
      n.until = x.until;
    }
    if (k === 'projects' && x.counts) {
      n.counts = { ...n.counts };
      for (const p of Object.keys(PROJECT_TYPES)) {
        if (x.counts[p] === undefined) continue;
        const v = txt(x.counts[p]);
        if (v && !/^\d{1,2}$/.test(v)) throw bad('The number of projects must be a whole number');
        if (v !== String(n.counts[p] ?? '')) log.push(`${PROJECT_TYPES[p]} projects: ${v || 'cleared'}`);
        n.counts[p] = v === '' ? '' : Number(v);
      }
    }
    t[k] = n;
  }
  for (const [k, v] of Object.entries(b.ready || {})) {
    if (!STACKS[k] || (v && !READY.includes(v))) throw bad('Unknown readiness');
    if (v !== (t.ready[k] || '')) log.push(`${STACKS[k]}: ${v || 'not set'}`);
    t.ready = { ...t.ready, [k]: v };
    if (!v) delete t.ready[k];
  }
  if (b.placement) {
    const placed = b.placement.status === 'Placed';
    if (!placed && b.placement.status !== 'In preparation') throw bad('Unknown placement status');
    const company = txt(b.placement.company).slice(0, 120), on = b.placement.on || isoDay(0);
    if (placed && !company) throw bad('Enter the company the student is placed in');
    if (placed && (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > isoDay(0))) throw bad('Pick the placement date (not in the future)');
    t.placement = placed ? { status: 'Placed', company, on } : { status: 'In preparation' };
    log.push(placed ? `Placed in ${company} on ${on.split('-').reverse().join('/')}` : 'Back to: In preparation');
  }
  if (b.classes) {
    const off = b.classes.status === 'Inactive';
    if (!off && b.classes.status !== 'Active') throw bad('Unknown class status');
    if (off && !INACTIVE_REASONS.includes(b.classes.reason)) throw bad('Pick the reason');
    const details = txt(b.classes.details).slice(0, 500);
    if (off && b.classes.reason === 'Other' && !details) throw bad('Write the reason');
    const was = t.classes;
    t.classes = off ? { status: 'Inactive', reason: b.classes.reason, details, since: was.status === 'Inactive' ? was.since : isoDay(0) } : { status: 'Active' };
    log.push(off ? `Inactive in classes: ${b.classes.reason}${details ? `. ${details}` : ''}` : 'Active in classes');
  }
  if (b.applying) {
    const v = b.applying.status;
    if (v && !APPLYING.includes(v)) throw bad('Unknown applying status');
    if ((v || '') !== t.applying.status) {
      log.push(`Applying to companies: ${v || 'not set'}`);
      t.applying = v ? { status: v, since: isoDay(0) } : { status: '' };
    }
  }
  if (b.lacking) {
    const v = words(b.lacking);
    if (v.join() !== t.lacking.join()) log.push(`Lacking in: ${v.join(', ') || 'nothing'}`);
    t.lacking = v;
  }
  if (b.remarks !== undefined) {
    const v = txt(b.remarks).slice(0, 2000);
    if (v !== t.remarks) log.push(`Remarks: ${v || 'cleared'}`);
    t.remarks = v;
  }
  tx(() => {
    run('UPDATE irp_students SET track_json = ? WHERE id = ?', JSON.stringify(t), st.id);
    if (log.length) { touch(st.id, userId); note(st.id, userId, log.join('\n')); }
  });
}

/** The ASE / mentor talked to the student just now. The time is always the server's, so it cannot be typed in. */
export function addInteraction(studentId, b, userId) {
  if (!HOW.includes(b.how)) throw bad('Pick how you contacted the student');
  const at = nowIso(), remarks = txt(b.remarks).slice(0, 1000);
  return Number(run('INSERT INTO irp_interactions(student_id, user_id, at, day, how, remarks) VALUES (?,?,?,?,?,?)', studentId, userId, at, isoDay(0), b.how, remarks).lastInsertRowid);
}

/** Add (a = null) or change one application of a student. */
export function saveApplication(studentId, a, b, userId) {
  let companyId = a?.company_id ?? null, name = a?.company_name ?? '';
  if (!a) {
    if (b.company_id) {
      const c = get('SELECT id, name FROM companies WHERE id = ?', Number(b.company_id));
      if (!c) throw bad('Company not found');
      companyId = c.id;
      name = c.name;
    } else name = txt(b.company_name).slice(0, 120);
    if (!name) throw bad('Pick the company');
    const twice = applicationsOf(studentId).some((x) => (companyId ? x.company_id === companyId : !x.company_id && compactName(x.company_name) === compactName(name)));
    if (twice) throw bad(`${name} is already in this student's list`, 409);
  }
  const status = b.status ?? a?.status ?? 'Applied';
  if (!APP_STATUSES.includes(status)) throw bad('Unknown status');
  const round = b.round !== undefined ? txt(b.round).slice(0, 60) : a?.round || '';
  if (status === 'Rejected' && !round) throw bad('Pick the round in which the student was rejected');
  const on = b.applied_on ?? a?.applied_on ?? isoDay(0);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) throw bad('Pick the date');
  const concepts = JSON.stringify(b.concepts !== undefined ? words(b.concepts) : JSON.parse(a?.concepts_json || '[]'));
  const remarks = b.remarks !== undefined ? txt(b.remarks).slice(0, 2000) : a?.remarks || '';
  return tx(() => {
    let id = a?.id;
    if (a) run('UPDATE irp_applications SET status=?, round=?, applied_on=?, concepts_json=?, remarks=?, updated_by=?, updated_at=? WHERE id=?', status, round, on, concepts, remarks, userId, nowIso(), id);
    else {
      id = Number(run(
        'INSERT INTO irp_applications(student_id, company_id, company_name, status, round, applied_on, concepts_json, remarks, updated_by) VALUES (?,?,?,?,?,?,?,?,?)',
        studentId, companyId, name, status, round, on, concepts, remarks, userId
      ).lastInsertRowid);
    }
    note(studentId, userId, `${name}: ${status}${round ? ` (${round})` : ''}${remarks ? `. ${remarks}` : ''}`);
    touch(studentId, userId);
    return { id, name, status, round };
  });
}
export function removeApplication(a, userId) {
  tx(() => {
    run('DELETE FROM irp_applications WHERE id = ?', a.id);
    note(a.student_id, userId, `${a.company_name}: removed from the list`);
    touch(a.student_id, userId);
  });
}
