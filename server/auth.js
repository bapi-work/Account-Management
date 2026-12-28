import { randomBytes, createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { q, one } from './db.js';
import { HttpError } from './http.js';

// What each role may do. Everyone signed in can read.
export const ROLES = {
  admin: { label: 'Admin', about: 'Everything, including users, branding, email and the activity log', can: ['services', 'usage', 'invoices', 'approve', 'admin'] },
  finance: { label: 'Finance', about: 'Manage services and usage; import, approve, reject and mark invoices paid', can: ['services', 'usage', 'invoices', 'approve'] },
  contributor: { label: 'Contributor', about: 'Record usage and import invoices; cannot approve', can: ['usage', 'invoices'] },
  viewer: { label: 'Viewer', about: 'Read-only access to dashboards, invoices and usage', can: [] },
};
export const secure = (process.env.PUBLIC_URL ?? '').startsWith('https://');
export const COOKIE = secure ? '__Host-session' : 'session';
const HOURS = 12;
const sha = s => createHash('sha256').update(s).digest('hex');

export const hashPassword = p => bcrypt.hash(p, 12);
const DUMMY = bcrypt.hashSync(randomBytes(16).toString('hex'), 12);
export const checkPassword = (p, hash) => bcrypt.compare(p, hash ?? DUMMY); // same time for unknown users

export async function startSession(res, userId) {
  const token = randomBytes(32).toString('base64url');
  await q('DELETE FROM sessions WHERE expires_at < now()');
  await q(`INSERT INTO sessions VALUES ($1,$2, now() + interval '${HOURS} hours')`, [sha(token), userId]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: HOURS * 3600_000 });
}
const readToken = req => (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
export async function endSession(req, res) {
  const t = readToken(req);
  if (t) await q('DELETE FROM sessions WHERE token_hash = $1', [sha(t)]);
  res.clearCookie(COOKIE, { path: '/', sameSite: 'strict', secure, httpOnly: true });
}
export const publicUser = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, can: ROLES[u.role].can, must_change_password: u.must_change_password });

export async function loadUser(req, _res, next) {
  const t = readToken(req);
  req.user = t ? await one('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active', [sha(t)]) : null;
  next();
}
export function signedIn(req, _res, next) {
  if (!req.user) throw new HttpError(401, 'Sign in to continue.');
  if (req.user.must_change_password) throw new HttpError(403, 'Change your password to continue.');
  next();
}
export const can = perm => (req, _res, next) => {
  if (!ROLES[req.user.role].can.includes(perm)) throw new HttpError(403, 'Your role does not allow this.');
  next();
};

export async function passwordLink(userId, hours) {
  const token = randomBytes(32).toString('base64url');
  await q('DELETE FROM password_tokens WHERE user_id = $1 OR expires_at < now()', [userId]);
  await q('INSERT INTO password_tokens VALUES ($1,$2, now() + make_interval(hours => $3))', [sha(token), userId, hours]);
  return `${(process.env.PUBLIC_URL ?? '').replace(/\/$/, '')}/#/set-password/${token}`;
}
export const takeToken = token => one('DELETE FROM password_tokens WHERE token_hash = $1 AND expires_at > now() RETURNING user_id', [sha(token)]);
