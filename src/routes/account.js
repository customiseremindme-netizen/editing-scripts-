import { Router } from 'express';
import { db } from '../db.js';
import * as auth from '../auth.js';
import { oneLine, UserError } from '../util.js';
import { config } from '../config.js';
import { orderItems } from '../services/orders.js';
import { sendMail } from '../mailer.js';
import { rateLimit } from '../security.js';

const r = Router();
const loginByIp = rateLimit({ windowMs: 15 * 60_000, max: 40 });
const loginByAccount = rateLimit({ windowMs: 15 * 60_000, max: 10, key: (req) => `${req.ip}|${oneLine(req.body?.email, 254).toLowerCase()}` });
const mailLimit = rateLimit({ windowMs: 60 * 60_000, max: 6 });

const form = (view, title) => (req, res, extra = {}) => res.page(view, { title, noindex: true, error: '', values: {}, next: auth.safeNext(req.query.next || req.body.next, ''), ...extra });
const loginPage = form('store/login', 'Sign in');
const registerPage = form('store/register', 'Create an account');

r.get('/login', (req, res) => (req.user ? res.redirect('/account') : loginPage(req, res)));
r.post('/login', loginByIp, loginByAccount, async (req, res) => {
  try {
    const user = await auth.checkLogin(req.body.email, req.body.password);
    auth.startSession(res, user, 'customer');
    res.redirect(303, auth.safeNext(req.body.next, '/account'));
  } catch (err) {
    if (!err.expose) throw err;
    res.status(err.status);
    loginPage(req, res, { error: err.message, values: req.body });
  }
});

r.get('/register', (req, res) => (req.user ? res.redirect('/account') : registerPage(req, res)));
r.post('/register', rateLimit({ windowMs: 60 * 60_000, max: 10 }), async (req, res) => {
  try {
    if (oneLine(req.body.name).length < 2) throw new UserError('Enter your name.');
    const user = await auth.createUser(req.body);
    auth.startSession(res, user, 'customer');
    sendMail(user.email, 'Confirm your email', 'verify', { user, link: `${config.baseUrl}/verify/${auth.issueEmailToken(user.id, 'verify')}` });
    res.redirect(303, auth.safeNext(req.body.next, '/account'));
  } catch (err) {
    if (!err.expose) throw err;
    res.status(err.status);
    registerPage(req, res, { error: err.message, values: req.body });
  }
});

r.post('/logout', (req, res) => { auth.endSession(req, res, 'customer'); res.redirect(303, '/'); });

r.get('/verify/:token', (req, res) => {
  const user = auth.useEmailToken(req.params.token, 'verify');
  if (user) auth.confirmEmail(user);
  res.flash(user ? 'ok' : 'error', user ? 'Email confirmed. Any earlier orders with this address are now in your account.' : 'That confirmation link has expired. You can send a new one from your account.');
  res.redirect('/account');
});
r.post('/account/verify', auth.requireCustomer, mailLimit, (req, res) => {
  sendMail(req.user.email, 'Confirm your email', 'verify', { user: req.user, link: `${config.baseUrl}/verify/${auth.issueEmailToken(req.user.id, 'verify')}` });
  res.flash('ok', `We sent a link to ${req.user.email}.`);
  res.redirect(303, '/account');
});

r.get('/forgot', (req, res) => res.page('store/forgot', { title: 'Reset your password', noindex: true }));
r.post('/forgot', mailLimit, (req, res) => {
  const user = db.get('SELECT * FROM users WHERE email = ? AND blocked = 0', oneLine(req.body.email, 254).toLowerCase());
  if (user) sendMail(user.email, 'Reset your password', 'reset', { user, link: `${config.baseUrl}/reset/${auth.issueEmailToken(user.id, 'reset')}` });
  res.flash('ok', 'If that email has an account, a reset link is on its way. It works for one hour.');
  res.redirect(303, '/forgot');
});
r.get('/reset/:token', (req, res) => {
  if (!auth.peekEmailToken(req.params.token, 'reset')) throw new UserError('That reset link has expired. Ask for a new one.', 410);
  res.page('store/reset', { title: 'Choose a new password', noindex: true, resetToken: req.params.token });
});
r.post('/reset/:token', async (req, res) => {
  const hash = await auth.hashPassword(req.body.password || '');
  const user = auth.useEmailToken(req.params.token, 'reset');
  if (!user) throw new UserError('That reset link has expired. Ask for a new one.', 410);
  db.update('users', user.id, { password_hash: hash });
  auth.endAllSessions(user.id);
  auth.confirmEmail(user);
  res.flash('ok', 'Password changed. Sign in with the new one.');
  res.redirect(303, user.role === 'admin' ? '/admin/login' : '/login');
});

r.get('/account', auth.requireCustomer, (req, res) => {
  const list = db.all("SELECT * FROM orders WHERE user_id = ? AND status != 'cancelled' ORDER BY id DESC", req.user.id);
  const library = [];
  for (const o of list) {
    o.items = orderItems(o.id);
    if (o.status === 'paid') for (const i of o.items) if (!library.some((x) => x.product_id === i.product_id)) library.push({ ...i, order_token: o.token });
  }
  res.page('store/account', { title: 'Your account', noindex: true, orders: list, library });
});
r.post('/account/profile', auth.requireCustomer, async (req, res) => {
  const name = oneLine(req.body.name, 100);
  if (name.length < 2) throw new UserError('Enter your name.');
  const patch = { name, phone: oneLine(req.body.phone, 20) };
  if (req.body.new_password) {
    if (!(await auth.verifyPassword(req.body.current_password || '', req.user.password_hash))) throw new UserError('Your current password is not right.');
    patch.password_hash = await auth.hashPassword(req.body.new_password);
  }
  db.update('users', req.user.id, patch);
  if (patch.password_hash) { auth.endAllSessions(req.user.id); auth.startSession(res, req.user, 'customer'); }
  res.flash('ok', 'Saved.');
  res.redirect(303, '/account#profile');
});

export default r;
