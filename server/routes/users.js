import { Router } from 'express';
import { all, get, run } from '../db.js';
import { hashPassword, publicUser, requireRole } from '../auth.js';
import { isStaff } from '../taskService.js';

const r = Router();
/** admin, ops (Ops team: company and interview updates for every company), mentor and employee (ASE). Only admins manage users. */
const ROLES = ['admin', 'ops', 'mentor', 'employee'];
const canManage = (actor, targetRole) => actor.role === 'admin' && ROLES.includes(targetRole);

r.get('/', (req, res) => {
  const users = all('SELECT * FROM users ORDER BY active DESC, role, name');
  if (isStaff(req.user)) return res.json(users.map(publicUser));
  res.json(users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, role: u.role })));
});

r.get('/unmapped-owners', requireRole('admin', 'ops'), (req, res) => {
  const rows = all("SELECT name, unmatched_owners FROM companies WHERE in_sheet = 1 AND unmatched_owners <> ''");
  const map = {};
  for (const row of rows)
    for (const n of row.unmatched_owners.split(',').map((x) => x.trim()).filter(Boolean)) (map[n] ||= []).push(row.name);
  res.json(Object.entries(map).map(([name, companies]) => ({ name, companies })));
});

/** Placements target per month (KPIs). Empty = no target. */
const toTarget = (v) => (v === '' || v == null ? null : Math.max(0, Math.round(Number(v))) || null);

r.post('/', requireRole('admin'), (req, res) => {
  const { name, email, password, role = 'employee', sheet_alias, phone, monthly_target } = req.body || {};
  if (!name?.trim() || !email?.trim() || !password) return res.status(400).json({ error: 'Name, email and password are required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!canManage(req.user, role)) return res.status(403).json({ error: `A ${req.user.role} cannot create a ${role}` });
  if (get('SELECT 1 FROM users WHERE email = ?', email.trim())) return res.status(409).json({ error: 'Email already exists' });
  const info = run(
    `INSERT INTO users(name, email, password_hash, role, sheet_alias, phone, monthly_target) VALUES (?,?,?,?,?,?,?)`,
    name.trim(), email.trim(), hashPassword(password), role, sheet_alias?.trim() || null, phone?.trim() || null, toTarget(monthly_target)
  );
  res.status(201).json(publicUser(get('SELECT * FROM users WHERE id = ?', info.lastInsertRowid)));
});

r.patch('/:id', requireRole('admin'), (req, res) => {
  const target = get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  const b = req.body || {};
  if (!canManage(req.user, target.role) || (b.role && !canManage(req.user, b.role)))
    return res.status(403).json({ error: 'You cannot edit this user' });
  if (target.id === req.user.id && (b.active === false || (b.role && b.role !== target.role)))
    return res.status(400).json({ error: 'You cannot deactivate yourself or change your own role' });
  if (b.email && get('SELECT 1 FROM users WHERE email = ? AND id <> ?', b.email.trim(), target.id))
    return res.status(409).json({ error: 'Email already exists' });

  const fields = {
    name: b.name?.trim() ?? target.name,
    email: b.email?.trim() ?? target.email,
    role: b.role ?? target.role,
    sheet_alias: 'sheet_alias' in b ? b.sheet_alias?.trim() || null : target.sheet_alias,
    phone: 'phone' in b ? b.phone?.trim() || null : target.phone,
    active: 'active' in b ? (b.active ? 1 : 0) : target.active,
    monthly_target: 'monthly_target' in b ? toTarget(b.monthly_target) : target.monthly_target,
  };
  run(
    `UPDATE users SET name=?, email=?, role=?, sheet_alias=?, phone=?, active=?, monthly_target=? WHERE id=?`,
    fields.name, fields.email, fields.role, fields.sheet_alias, fields.phone, fields.active, fields.monthly_target, target.id
  );
  if (b.password) {
    if (b.password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
    run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), target.id);
  }
  res.json(publicUser(get('SELECT * FROM users WHERE id = ?', target.id)));
});

export default r;
