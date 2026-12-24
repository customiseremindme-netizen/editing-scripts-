import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.js';
import { config } from './config.js';
import { now, token, sha256, UserError, email as parseEmail, oneLine } from './util.js';

const scrypt = promisify(crypto.scrypt);
const N = 2 ** 15, r = 8, p = 1, KEYLEN = 32;
const opts = { N, r, p, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  if (String(password).length < 8) throw new UserError('Use a password with at least 8 characters.');
  if (String(password).length > 200) throw new UserError('That password is too long.');
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, opts);
  return `${salt.toString('base64')}:${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((s) => Buffer.from(s, 'base64'));
  const got = await scrypt(String(password).slice(0, 200), salt, KEYLEN, opts);
  return crypto.timingSafeEqual(got, key);
}

// Compared against when the email is unknown, so both cases take the same time.
const decoy = hashPassword(token());

const COOKIE = { customer: 'sid', admin: 'asid' };
const HOURS = { customer: 24 * 30, admin: 12 };
const cookieOpts = (kind) => ({ httpOnly: true, sameSite: 'lax', secure: config.https, path: kind === 'admin' ? '/admin' : '/' });

export function readCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed cookie */ }
  }
  return out;
}

export function startSession(res, user, kind) {
  const t = token(32);
  const ms = HOURS[kind] * 3600_000;
  db.run('DELETE FROM sessions WHERE expires_at < ?', now());
  db.insert('sessions', { token_hash: sha256(t), user_id: user.id, kind, expires_at: new Date(Date.now() + ms).toISOString() });
  db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
  res.cookie(COOKIE[kind], t, { ...cookieOpts(kind), maxAge: ms });
}

export function endSession(req, res, kind) {
  const t = req.cookies[COOKIE[kind]];
  if (t) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(t));
  res.clearCookie(COOKIE[kind], cookieOpts(kind));
}

export const endAllSessions = (userId) => db.run('DELETE FROM sessions WHERE user_id = ?', userId);

function sessionUser(req, kind) {
  const t = req.cookies[COOKIE[kind]];
  if (!t) return null;
  return db.get(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.kind = ? AND s.expires_at > ? AND u.blocked = 0`,
    sha256(t), kind, now(),
  ) || null;
}

export function loadCustomer(req, res, next) {
  req.cookies = readCookies(req);
  req.user = sessionUser(req, 'customer');
  res.locals.user = req.user;
  next();
}

export function requireCustomer(req, res, next) {
  if (req.user) return next();
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

export function requireAdmin(req, res, next) {
  const user = sessionUser(req, 'admin');
  if (!user || user.role !== 'admin') {
    if (req.method !== 'GET') return res.redirect(303, '/admin/login');
    return res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
  req.admin = user;
  res.locals.admin = user;
  next();
}

/** Redirect targets from the query string must stay on this site. */
export const safeNext = (value, fallback) => (/^\/(?![/\\])[^\s\\]*$/.test(value || '') ? value : fallback);

export async function checkLogin(emailInput, password, role) {
  const user = db.get('SELECT * FROM users WHERE email = ?', oneLine(emailInput, 254).toLowerCase());
  const ok = await verifyPassword(password || '', user?.password_hash || (await decoy));
  if (!user || !ok || (role === 'admin' && user.role !== 'admin')) throw new UserError('That email and password do not match.', 401);
  if (user.blocked) throw new UserError('This account is blocked. Please contact support.', 403);
  return user;
}

export async function createUser({ email, password, name = '', phone = '', role = 'customer', verified = false }) {
  const address = parseEmail(email);
  if (db.get('SELECT 1 FROM users WHERE email = ?', address)) throw new UserError('An account with this email already exists. Try signing in instead.', 409);
  const id = db.insert('users', {
    email: address, name: oneLine(name, 100), phone: oneLine(phone, 20), password_hash: await hashPassword(password),
    role, email_verified_at: verified ? now() : null, created_at: now(),
  });
  return db.get('SELECT * FROM users WHERE id = ?', id);
}

/** Creates an admin, or gives the account with that email admin rights and the new password. */
export async function makeAdmin(emailInput, password) {
  const address = parseEmail(emailInput);
  const existing = db.get('SELECT * FROM users WHERE email = ?', address);
  if (!existing) return createUser({ email: address, password, name: 'Admin', role: 'admin', verified: true });
  db.update('users', existing.id, { role: 'admin', blocked: 0, password_hash: await hashPassword(password) });
  endAllSessions(existing.id);
  return db.get('SELECT * FROM users WHERE id = ?', existing.id);
}

export function issueEmailToken(userId, purpose) {
  const t = token(32);
  const hours = purpose === 'reset' ? 1 : 72;
  db.tx(() => {
    db.run('DELETE FROM email_tokens WHERE (user_id = ? AND purpose = ?) OR expires_at < ?', userId, purpose, now());
    db.insert('email_tokens', { token_hash: sha256(t), user_id: userId, purpose, expires_at: new Date(Date.now() + hours * 3600_000).toISOString() });
  });
  return t;
}

export const peekEmailToken = (t, purpose) =>
  db.get(
    `SELECT u.* FROM email_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.purpose = ? AND t.expires_at > ?`,
    sha256(String(t)), purpose, now(),
  );

export function useEmailToken(t, purpose) {
  const user = peekEmailToken(t, purpose);
  if (user) db.run('DELETE FROM email_tokens WHERE token_hash = ?', sha256(String(t)));
  return user;
}

/** Orders placed as a guest join the account only once the address is proven to belong to it. */
export function confirmEmail(user) {
  db.tx(() => {
    db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', now(), user.id);
    db.run('UPDATE orders SET user_id = ? WHERE email = ? AND user_id IS NULL', user.id, user.email);
  });
}
