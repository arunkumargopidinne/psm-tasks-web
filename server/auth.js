import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { get, secret } from './db.js';

const COOKIE = 'psm_token';
const jwtSecret = () => secret('jwt_secret');

export const hashPassword = (p) => bcrypt.hashSync(p, 10);
export const checkPassword = (p, h) => bcrypt.compareSync(p, h);

export const publicUser = (u) =>
  u && {
    id: u.id, name: u.name, email: u.email, role: u.role, sheet_alias: u.sheet_alias, phone: u.phone,
    monthly_target: u.monthly_target, active: !!u.active, created_at: u.created_at,
  };

export function issueToken(res, user) {
  const token = jwt.sign({ uid: user.id }, jwtSecret(), { expiresIn: '30d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_INSECURE !== 'true',
    maxAge: 30 * 24 * 3600 * 1000,
  });
  return token;
}
export const clearToken = (res) => res.clearCookie(COOKIE);

/** Accepts the cookie (web/PWA) or `Authorization: Bearer` (scripts, native wrappers). */
export function requireAuth(req, res, next) {
  const raw = req.cookies?.[COOKIE] || (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!raw) return res.status(401).json({ error: 'Not signed in' });
  try {
    const { uid, iat } = jwt.verify(raw, jwtSecret());
    const user = get('SELECT * FROM users WHERE id = ? AND active = 1', uid);
    if (!user) return res.status(401).json({ error: 'Account disabled' });
    req.user = user;
    // every day the app is used, the 30 days start again: only people who stay away for a month sign in again
    if (req.cookies?.[COOKIE] && Date.now() / 1000 - iat > 86400) issueToken(res, user);
    next();
  } catch {
    res.status(401).json({ error: 'Session expired' });
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'You do not have permission for this' });
