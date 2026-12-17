import { Router } from 'express';
import { all, get, run } from '../db.js';
import { requireRole } from '../auth.js';
import { isStaff, companyOwnerIds } from '../taskService.js';
import { notify } from '../notify.js';
import { isoDay } from '../pipeline.js';
import * as I from '../irp.js';

// Admins and Ops see every IRP student; ASEs and mentors the students assigned to them in the IRP sheet.
// The ASE of a company also sees (and updates) the students who applied to that company.
const r = Router();
const mine = (u, st) => isStaff(u) || (!!st && st.owner_id === u.id);
const worksOn = (u, companyId) => isStaff(u) || (!!companyId && companyOwnerIds(companyId).includes(u.id));
function load(req, res) {
  const st = get('SELECT s.*, u.name AS owner FROM irp_students s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = ?', Number(req.params.id));
  if (!st || !mine(req.user, st)) { res.status(404).json({ error: 'Student not found' }); return null; }
  return st;
}

const slotOf = (req) => (Object.hasOwn(I.SLOTS, req.query.slot || '') ? req.query.slot : '');

r.get('/', (req, res) => {
  const staff = isStaff(req.user);
  const everyone = I.listStudents({ userId: staff ? null : req.user.id });
  // morning / afternoon: the list and all the counts are for that batch only
  const students = slotOf(req) ? everyone.filter((s) => s.slotKey === slotOf(req)) : everyone;
  const summary = I.summaryOf(students);
  if (req.query.brief) return res.json({ summary });
  const out = { students, summary, slots: I.slotsOf(everyone), total: everyone.filter((s) => !s.removed).length, choices: I.choices(), staff, sync: I.irpStatus() };
  if (staff) {
    const by = new Map();
    for (const s of students) by.set(s.owner_id || 0, [...(by.get(s.owner_id || 0) || []), s]);
    out.byOwner = [...by].map(([id, l]) => ({ id, name: id ? l[0].owner : 'No mentor', ...I.summaryOf(l) }))
      .filter((o) => o.students).sort((a, b) => !a.id - !b.id || a.name.localeCompare(b.name));
    const unknown = {};
    for (const s of everyone) if (s.mentor_raw && !s.owner_id) unknown[s.mentor_raw] = (unknown[s.mentor_raw] || 0) + 1;
    out.unknownMentors = Object.entries(unknown).map(([name, n]) => ({ name, n }));
    out.people = all("SELECT id, name FROM users WHERE active = 1 AND role IN ('employee','mentor') ORDER BY name");
  }
  res.json(out);
});
r.post('/sync', requireRole('admin', 'ops'), async (req, res) => {
  const s = await I.syncIrp();
  res.status(s.ok ? 200 : 502).json(s);
});
r.put('/mentor-name', requireRole('admin', 'ops'), (req, res) => {
  const { name, user_id } = req.body || {};
  if (!name || !get("SELECT 1 FROM users WHERE id = ? AND active = 1 AND role IN ('employee','mentor')", Number(user_id))) return res.status(400).json({ error: 'Pick a team member' });
  I.setMentorName(name, user_id);
  res.json({ ok: true });
});

// who talked to how many students on a day: everyone for admins / Ops, else my own
r.get('/daily', (req, res) => {
  const today = isoDay(0), day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') && !Number.isNaN(Date.parse(req.query.day)) && req.query.day <= today ? req.query.day : today;
  res.json({ today, ...I.dailyReport(day, isStaff(req.user) ? null : req.user.id, slotOf(req)) });
});
r.delete('/interactions/:id', (req, res) => {
  const i = get('SELECT * FROM irp_interactions WHERE id = ?', Number(req.params.id));
  // a wrong tap can be undone by the person on the same day; later only by an admin
  if (!i || !(req.user.role === 'admin' || (i.user_id === req.user.id && i.day === isoDay(0)))) return res.status(404).json({ error: 'Not found' });
  run('DELETE FROM irp_interactions WHERE id = ?', i.id);
  res.json({ ok: true });
});
r.post('/:id/interactions', (req, res) => {
  const st = load(req, res);
  if (!st) return;
  res.status(201).json({ id: I.addInteraction(st.id, req.body || {}, req.user.id) });
});

r.get('/company/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!worksOn(req.user, id)) return res.status(404).json({ error: 'Company not found' });
  res.json({
    applications: I.companyApplications(id).map((a) => ({ ...a, canOpen: mine(req.user, a) })),
    students: I.listStudents().filter((s) => !s.removed).map((s) => ({ id: s.id, name: s.name, code: s.code, owner: s.owner })),
    choices: I.choices(),
  });
});

/** Tell the student's ASE / mentor when somebody else changed a result. */
async function tellOwner(st, saved, user) {
  if (!st.owner_id || st.owner_id === user.id) return;
  await notify([st.owner_id], { type: 'status', title: `${st.name}: ${saved.status} at ${saved.name}`, body: `${saved.round ? `${saved.round}. ` : ''}Updated by ${user.name}.`, url: `/irp/${st.id}`, email: false }).catch(() => {});
}
r.post('/applications', async (req, res) => {
  const b = req.body || {};
  const st = get('SELECT * FROM irp_students WHERE id = ?', Number(b.student_id));
  if (!st || !(mine(req.user, st) || worksOn(req.user, Number(b.company_id)))) return res.status(404).json({ error: 'Pick the student' });
  const saved = I.saveApplication(st.id, null, b, req.user.id);
  await tellOwner(st, saved, req.user);
  res.status(201).json(saved);
});
function loadApp(req, res) {
  const a = get('SELECT * FROM irp_applications WHERE id = ?', Number(req.params.id));
  const st = a && get('SELECT * FROM irp_students WHERE id = ?', a.student_id);
  if (!a || !(mine(req.user, st) || worksOn(req.user, a.company_id))) { res.status(404).json({ error: 'Not found' }); return []; }
  return [a, st];
}
r.patch('/applications/:id', async (req, res) => {
  const [a, st] = loadApp(req, res);
  if (!a) return;
  const saved = I.saveApplication(st.id, a, req.body || {}, req.user.id);
  if (saved.status !== a.status || saved.round !== (a.round || '')) await tellOwner(st, saved, req.user);
  res.json(saved);
});
r.delete('/applications/:id', (req, res) => {
  const [a] = loadApp(req, res);
  if (!a) return;
  I.removeApplication(a, req.user.id);
  res.json({ ok: true });
});

r.get('/:id', (req, res) => {
  const st = load(req, res);
  if (!st) return;
  const { track_json, skills_json, buckets_json, key, ...rest } = st;
  const buckets = JSON.parse(buckets_json || '{}');
  res.json({
    ...rest, track: I.trackOf(st), skills: JSON.parse(skills_json || '{}'), buckets, mock: I.mockLevels(buckets),
    applications: I.applicationsOf(st.id).map((a) => ({ ...a, canOpen: worksOn(req.user, a.company_id) && !!a.company_id })),
    interactions: I.interactionsOf(st.id).map((i) => ({ ...i, canRemove: req.user.role === 'admin' || (i.user_id === req.user.id && i.day === isoDay(0)) })),
    log: all('SELECT l.id, l.text, l.created_at, u.name AS by_name FROM irp_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.student_id = ? ORDER BY l.id DESC LIMIT 30', st.id),
    companies: all('SELECT id, name, req_month AS month FROM companies WHERE in_sheet = 1 ORDER BY req_month DESC, name'),
    choices: I.choices(),
  });
});
r.patch('/:id', (req, res) => {
  const st = load(req, res);
  if (!st) return;
  I.saveTrack(st, req.body || {}, req.user.id);
  res.json({ ok: true });
});

export default r;
