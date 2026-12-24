import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import { config, paths } from '../config.js';
import * as auth from '../auth.js';
import { settings, saveSettings, forgetSettings, defaults, STATES, OUTSIDE_INDIA } from '../settings.js';
import { THEMES } from '../themes.js';
import * as u from '../util.js';
import * as catalog from '../services/catalog.js';
import * as orders from '../services/orders.js';
import { backup } from '../services/bundle.js';
import { takePiece, finishedUploads } from '../services/uploads.js';
import { overview, todo, dayStart } from '../services/reports.js';
import { razorpayReady } from '../services/razorpay.js';
import { smtpReady, sendMail } from '../mailer.js';
import { rateLimit } from '../security.js';
import { showProduct } from './store.js';

const r = Router();
const { UserError, clean, oneLine, now } = u;
const PER_PAGE = 50;

/* ---------- Sign in ---------- */

const signInLimit = rateLimit({ windowMs: 15 * 60_000, max: 10 });
r.get('/login', (req, res) => res.page('admin/login', { layout: 'admin/bare', title: 'Admin sign in', next: auth.safeNext(req.query.next, ''), error: '', email: '' }));
r.post('/login', signInLimit, async (req, res) => {
  try {
    const user = await auth.checkLogin(req.body.email, req.body.password, 'admin');
    auth.startSession(res, user, 'admin');
    res.redirect(303, auth.safeNext(req.body.next, '/admin'));
  } catch (err) {
    if (!err.expose) throw err;
    res.status(err.status).page('admin/login', { layout: 'admin/bare', title: 'Admin sign in', next: auth.safeNext(req.body.next, ''), error: err.message, email: req.body.email });
  }
});

/* The owner's first sign-in. Each SETUP_KEY opens this page once, so a new key also lets back in an owner who lost the password. */
const setupPage = (res, extra = {}) => res.page('admin/setup', { layout: 'admin/bare', title: 'Choose your sign-in', error: '', email: '', ...extra });
r.use('/setup/:key', (req, res, next) => {
  const key = u.sha256(req.params.key);
  if (config.setupKey.length >= 24 && key === u.sha256(config.setupKey) && key !== settings()._setup_used) return next();
  res.flash('error', 'That setup link has been used or is not right. Sign in here instead.');
  res.redirect(303, '/admin/login');
});
r.get('/setup/:key', (req, res) => setupPage(res));
r.post('/setup/:key', signInLimit, async (req, res) => {
  try {
    const user = await auth.makeAdmin(req.body.email, req.body.password);
    db.run("INSERT INTO settings (key, value) VALUES ('_setup_used', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", u.sha256(req.params.key));
    forgetSettings();
    auth.startSession(res, user, 'admin');
    done(res, '/admin', 'Welcome. This is where you run the store.');
  } catch (err) {
    if (!err.expose) throw err;
    res.status(err.status);
    setupPage(res, { error: err.message, email: req.body.email });
  }
});

r.use(auth.requireAdmin);
r.use((req, res, next) => {
  res.locals.todo = todo();
  next();
});
r.post('/logout', (req, res) => { auth.endSession(req, res, 'admin'); res.redirect(303, '/admin/login'); });

const done = (res, to, text) => { if (text) res.flash('ok', text); res.redirect(303, to); };
const find = (table, id) => {
  const row = db.get(`SELECT * FROM ${table} WHERE id = ?`, Number(id) || 0);
  if (!row) throw new UserError('That item was not found.', 404);
  return row;
};
const page = (req) => Math.max(1, parseInt(req.query.page, 10) || 1);
const on = (v) => (v ? 1 : 0);
const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
const sendCsv = (res, name, rows) => res.type('text/csv').attachment(`${name}-${u.day()}.csv`).send(u.csv(rows));

/* ---------- Overview ---------- */

r.get('/', (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  res.page('admin/overview', {
    title: 'Overview', report: overview(days), main: catalog.headline(),
    recent: db.all("SELECT * FROM orders WHERE status IN ('paid','review','refunded') ORDER BY id DESC LIMIT 8"),
    checks: [
      { ok: razorpayReady() || (settings().upi_enabled === '1' && settings().upi_id), text: 'Take payments', hint: 'Add Razorpay keys or turn on direct UPI.', href: '/admin/settings#payments' },
      { ok: smtpReady(), text: 'Send email', hint: 'Add SMTP details so buyers get their download links by email.', href: '/admin/settings#email' },
      { ok: Boolean(settings().support_email), text: 'Add a support email', hint: 'It is shown on the site and on invoices.', href: '/admin/settings#store' },
      { ok: !config.temporary, text: 'Connect your own domain', hint: 'This is a temporary address. Search engines are asked to skip it.', href: 'https://hpanel.hostinger.com/websites' },
      { ok: res.locals.todo.samples === 0 && res.locals.todo.packs > 0, text: res.locals.todo.samples ? 'Replace the samples' : 'Publish your first pack', hint: 'Add your own tools, put them in packs, then remove the samples.', href: '/admin/packs' },
    ],
  });
});

/* ---------- Orders ---------- */

function orderFilter(req) {
  const status = orders.STATUS_LABELS[req.query.status] ? req.query.status : '';
  const q = oneLine(req.query.q, 80);
  const from = /^\d{4}-\d\d-\d\d$/.test(req.query.from || '') ? req.query.from : '';
  const to = /^\d{4}-\d\d-\d\d$/.test(req.query.to || '') ? req.query.to : '';
  const where = ['1=1'], args = [];
  if (status) { where.push('status = ?'); args.push(status); }
  if (q) {
    where.push("(number LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR payment_reference LIKE ? ESCAPE '\\' OR COALESCE(gateway_payment_id,'') LIKE ? ESCAPE '\\' OR COALESCE(invoice_number,'') LIKE ? ESCAPE '\\')");
    args.push(...Array(6).fill(like(q)));
  }
  if (from) { where.push('created_at >= ?'); args.push(dayStart(from)); }
  if (to) { where.push('created_at < ?'); args.push(dayStart(u.shiftDay(to, 1))); }
  return { status, q, from, to, sql: where.join(' AND '), args };
}

r.get('/orders', (req, res) => {
  const f = orderFilter(req), p = page(req);
  const { n } = db.get(`SELECT COUNT(*) AS n FROM orders WHERE ${f.sql}`, ...f.args);
  res.page('admin/orders', {
    title: 'Orders', f, page: p, pages: Math.max(1, Math.ceil(n / PER_PAGE)), count: n,
    query: new URLSearchParams({ status: f.status, q: f.q, from: f.from, to: f.to }).toString(),
    counts: Object.fromEntries(db.all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').map((x) => [x.status, x.n])),
    orders: db.all(`SELECT o.*, (SELECT GROUP_CONCAT(title, ', ') FROM order_items WHERE order_id = o.id) AS titles FROM orders o WHERE ${f.sql} ORDER BY id DESC LIMIT ? OFFSET ?`, ...f.args, PER_PAGE, (p - 1) * PER_PAGE),
  });
});

r.get('/orders.csv', (req, res) => {
  const f = orderFilter(req);
  const rs = (v) => v / 100;
  sendCsv(res, 'orders', [
    ['Order', 'Date', 'Status', 'Invoice', 'Name', 'Email', 'Phone', 'Company', 'GSTIN', 'State', 'Items', 'Subtotal', 'Discount', 'Coupon', 'Total', 'Taxable', 'GST rate', 'CGST', 'SGST', 'IGST', 'Method', 'Payment ID', 'Reference', 'Paid on', 'Refunded on'],
    ...db.all(`SELECT o.*, (SELECT GROUP_CONCAT(title, '; ') FROM order_items WHERE order_id = o.id) AS titles FROM orders o WHERE ${f.sql} ORDER BY id`, ...f.args).map((o) => [
      o.number, u.day(o.created_at), orders.STATUS_LABELS[o.status], o.invoice_number, o.name, o.email, o.phone, o.company, o.gstin, o.state, o.titles,
      rs(o.subtotal), rs(o.discount), o.coupon_code, rs(o.total), rs(o.taxable), o.tax_rate, rs(o.cgst), rs(o.sgst), rs(o.igst),
      orders.METHOD_LABELS[o.payment_method], o.gateway_payment_id, o.payment_reference, o.paid_at && u.day(o.paid_at), o.refunded_at && u.day(o.refunded_at),
    ]),
  ]);
});

r.get('/orders/new', (req, res) => res.page('admin/order-new', {
  title: 'Add an order', states: [...STATES, OUTSIDE_INDIA],
  products: db.all("SELECT id, title, price, kind, sell_alone FROM products WHERE status = 'published' ORDER BY kind, price DESC, title"),
}));
r.post('/orders/new', (req, res) => {
  const products = catalog.purchasable(ids(req.body.products), { any: true });
  if (!products.length) throw new UserError('Choose at least one pack or tool.');
  const gift = Boolean(req.body.gift);
  const order = orders.createOrder({ products, customer: req.body, method: 'manual', gift });
  orders.markPaid(order.id, { method: 'manual', reference: oneLine(req.body.reference, 60), note: gift ? 'Given free by admin' : 'Added by admin as already paid' });
  done(res, `/admin/orders/${order.id}`, `Order ${order.number} added. The download links are on their way to ${order.email}.`);
});

r.get('/orders/:id', (req, res) => {
  const order = find('orders', req.params.id);
  res.page('admin/order', {
    title: order.number, order, items: orders.orderItems(order.id), events: orders.orderEvents(order.id),
    downloads: db.all('SELECT d.*, oi.title FROM downloads d JOIN order_items oi ON oi.id = d.order_item_id WHERE oi.order_id = ? ORDER BY d.id DESC LIMIT 50', order.id),
    link: `${config.baseUrl}/order/${order.token}`,
  });
});
r.post('/orders/:id/paid', (req, res) => {
  const order = find('orders', req.params.id);
  const reference = oneLine(req.body.reference, 60);
  if (!orders.markPaid(order.id, { reference, note: `Marked as paid by admin${reference ? `, reference ${reference}` : ''}` })) throw new UserError('This order is already settled.');
  done(res, `/admin/orders/${order.id}`, 'Marked as paid. The buyer now has their downloads.');
});
r.post('/orders/:id/refund', async (req, res) => {
  const order = find('orders', req.params.id);
  await orders.refundOrder(order.id);
  done(res, `/admin/orders/${order.id}`, 'Refund recorded and downloads turned off.');
});
r.post('/orders/:id/cancel', (req, res) => {
  orders.cancelOrder(find('orders', req.params.id).id);
  done(res, `/admin/orders/${req.params.id}`, 'Order cancelled.');
});
r.post('/orders/:id/reset', (req, res) => {
  orders.resetDownloads(find('orders', req.params.id).id);
  done(res, `/admin/orders/${req.params.id}`, 'Download limit reset.');
});
r.post('/orders/:id/resend', async (req, res) => {
  const order = find('orders', req.params.id);
  if (order.status !== 'paid') throw new UserError('Only paid orders have download links.');
  const address = u.email(req.body.email || order.email);
  if (address !== order.email.toLowerCase()) {
    db.update('orders', order.id, { email: address, user_id: null });
    orders.addEvent(order.id, `Email changed from ${order.email} to ${address}`);
  }
  const sent = await sendMail(address, `Your downloads: order ${order.number}`, 'order-paid', { order: orders.orderById(order.id), items: orders.orderItems(order.id) });
  orders.addEvent(order.id, sent ? `Download email sent to ${address}` : `Download email to ${address} was not delivered`);
  if (!sent) throw new UserError('The email was not sent. Check the email settings, or copy the order link and send it yourself.');
  done(res, `/admin/orders/${order.id}`, `Email sent to ${address}.`);
});

/* ---------- Packs and tools ---------- */

const upload = multer({ dest: paths.tmp, limits: { fileSize: config.maxUploadMb * 1024 ** 2, files: 30, fieldSize: 2 * 1024 ** 2 }, defParamCharset: 'utf8' })
  .fields([{ name: 'images', maxCount: 12 }, { name: 'files', maxCount: 18 }]);

const blank = {
  id: 0, title: '', subtitle: '', slug: '', category_id: null, description: '', included: '', requirements: '', works_with: '', version: '1.0', changelog: '', price: 0, compare_price: null,
  status: 'draft', featured: 0, share_new: 1, sell_alone: 0, demo_url: '', video_url: '', seo_title: '', seo_description: '', sample: 0,
};
const ids = (v) => [].concat(v ?? []).map(Number).filter(Boolean);
const editorOf = (p) => `/admin/${p.kind}s/${p.id}`;

/** Says what a change to a pack or tool did to earlier buyers and to other packs. */
function packNews() {
  const { buyers, unpublished } = catalog.syncPacks();
  return [
    buyers && `${u.plural(buyers, 'earlier order')} got the new tools too.`,
    unpublished.length && `${unpublished.join(' and ')} had nothing left inside, so ${unpublished.length > 1 ? 'they are' : 'it is'} now a draft.`,
  ].filter(Boolean).join(' ');
}

function listItems(kind, title) {
  return (req, res) => {
    const status = ['draft', 'published', 'archived'].includes(req.query.status) ? req.query.status : '';
    const q = oneLine(req.query.q, 80);
    const where = ['p.kind = ?', status ? 'p.status = ?' : "p.status != 'archived'"], args = status ? [kind, status] : [kind];
    if (q) { where.push("p.title LIKE ? ESCAPE '\\'"); args.push(like(q)); }
    const items = db.all(
      `SELECT p.*, c.name AS category_name, COALESCE(c.id, 0) AS tone,
        (SELECT filename FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image,
        (SELECT COUNT(*) FROM product_files f WHERE f.product_id = p.id) AS files,
        (SELECT COUNT(DISTINCT o.id) FROM order_item_products x JOIN order_items oi ON oi.id = x.order_item_id JOIN orders o ON o.id = oi.order_id WHERE x.product_id = p.id AND o.status = 'paid') AS buyers,
        (SELECT COALESCE(SUM(oi.paid_amount),0) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = p.id AND o.status = 'paid') AS revenue
       FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE ${where.join(' AND ')} ORDER BY ${kind === 'pack' ? 'p.price, p.id' : 'COALESCE(c.sort, 999), p.id'}`, ...args);
    if (kind === 'pack') for (const p of items) p.tools = catalog.toolsOf(p.id, { all: true });
    res.page(`admin/${kind}s`, { title, status, q, items, inPacks: catalog.packsByTool() });
  };
}
r.get('/packs', listItems('pack', 'Packs'));
r.get('/tools', listItems('tool', 'Tools'));

const editForm = (res, p, extra = {}) => res.page(`admin/${p.kind}`, {
  title: p.id ? p.title : `Add a ${p.kind}`, p, images: p.id ? catalog.imagesOf(p.id) : [], files: p.id ? catalog.filesOf(p.id) : [],
  categories: db.all('SELECT * FROM categories ORDER BY sort, name'),
  choices: db.all(`SELECT p.id, p.title, p.status, p.price, p.category_id, COALESCE(c.id, 0) AS tone, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.kind = ? AND p.status != 'archived' ORDER BY COALESCE(c.sort, 999), p.price, p.id`, p.kind === 'pack' ? 'tool' : 'pack'),
  chosen: p.id ? db.all('SELECT pack_id, product_id FROM pack_items WHERE pack_id = ? OR product_id = ?', p.id, p.id).map((x) => (p.kind === 'pack' ? x.product_id : x.pack_id)) : [],
  priceText: p.id ? String(p.price / 100) : '', compareText: p.compare_price ? String(p.compare_price / 100) : '', error: '', ...extra,
});

/** Checks the form and turns it into a database row. Errors name their field, so the editor can jump to it. */
function readForm(kind, b, existing) {
  const pack = kind === 'pack';
  const wrong = (field, message) => { throw Object.assign(new UserError(message), { field }); };
  const read = (field, fn) => { try { return fn(b[field]); } catch (err) { throw Object.assign(err, { field }); } };
  const title = oneLine(b.title, 140);
  if (title.length < 3) wrong('title', `Give the ${kind} a name.`);
  const priced = pack || b.sell_alone;
  if (priced && !String(b.price ?? '').trim()) wrong('price', 'Enter a price, or 0 to give it away.');
  const price = priced ? read('price', (v) => u.parseRupees(v)) : 0;
  if (price > 0 && price < 100) wrong('price', 'The lowest price a gateway accepts is ₹1. Use 0 to give it away.');
  const compare = priced ? read('compare_price', (v) => u.parseRupees(v, { optional: true })) : null;
  if (compare !== null && compare <= price) wrong('compare_price', 'The "was" price must be higher than the price, or left empty.');
  const row = {
    kind, title, subtitle: oneLine(b.subtitle, 240), slug: catalog.uniqueSlug('products', b.slug || title, existing.id), description: clean(b.description, 40_000),
    included: clean(b.included, 4000), requirements: clean(b.requirements, 4000), price, compare_price: compare, video_url: read('video_url', (v) => u.url(v, 'Video link')),
    seo_title: oneLine(b.seo_title, 120), seo_description: oneLine(b.seo_description, 300), updated_at: now(),
    ...(pack
      ? { featured: on(b.featured), share_new: on(b.share_new), sell_alone: 1 }
      : { category_id: Number(b.category_id) || null, works_with: oneLine(b.works_with, 120), version: oneLine(b.version, 20) || '1.0', changelog: clean(b.changelog, 6000), sell_alone: on(b.sell_alone), demo_url: read('demo_url', (v) => u.url(v, 'Demo link')) }),
  };
  if (row.video_url && !u.videoEmbed(row.video_url)) wrong('video_url', 'The video link must be from YouTube or Vimeo.');
  return row;
}

/* The editor sends its files here first, piece by piece, and names them in the form it saves. */
r.post('/uploads/:id', async (req, res) => {
  try {
    await takePiece(req.params.id, Number(req.query.at), req);
    res.json({ ok: true });
  } catch (err) {
    if (!req.complete && !err.expose) return res.destroy(); // the connection dropped, and the editor sends that piece again
    throw err;
  }
});

async function saveItem(kind, req, res) {
  // The editor saves in the background and asks for JSON, which keeps chosen files on screen when something is wrong.
  const quiet = Boolean(req.get('x-save'));
  const leave = (to) => (quiet ? res.json({ to }) : res.redirect(303, to));
  const files = req.files?.files || [], images = req.files?.images || [];
  let saved = false;
  const isNew = req.params.id === 'new';
  const existing = isNew ? { ...blank, kind } : find('products', req.params.id);
  if (existing.kind !== kind) throw new UserError('That item was not found.', 404);
  const b = req.body, picked = ids(kind === 'pack' ? b.tools : b.packs);
  try {
    const early = await finishedUploads(b.sent);
    files.push(...early.files);
    images.push(...early.images);
    const row = readForm(kind, b, existing);
    const wanted = ['draft', 'published', 'archived'].includes(b.status) ? b.status : 'draft';
    const id = isNew ? db.insert('products', { ...row, status: 'draft', created_at: now() }) : existing.id;
    if (!isNew) db.update('products', id, row);
    if (row.featured) db.run("UPDATE products SET featured = 0 WHERE kind = 'pack' AND id != ?", id); // only one pack leads the store
    // From here on it is saved, so later problems return to its page instead of losing the text.
    const back = editorOf({ kind, id });
    saved = true;
    try {
      catalog.setPackItems(kind === 'pack' ? { packId: id } : { toolId: id }, picked);
      for (const f of files) await catalog.addFile(id, f.path, f.originalname);
      for (const f of images) await catalog.addImage(id, f.path, row.title);
      if (wanted === 'published' && !catalog.deliverable({ id, kind })) {
        db.update('products', id, { status: 'draft' });
        throw new UserError(kind === 'pack' ? 'Saved as a draft. Put at least one published tool in the pack first, or buyers would get nothing.' : 'Saved as a draft. Add at least one download file before publishing, or buyers would get nothing.');
      }
      db.update('products', id, { status: wanted });
    } catch (err) {
      if (!err.expose) throw err;
      res.flash('error', [err.message, packNews()].filter(Boolean).join(' '));
      return leave(back);
    }
    const stuck = kind === 'tool' && wanted === 'published' && !row.sell_alone && !catalog.packsByTool().has(id);
    res.flash('ok', [wanted === 'published' ? 'Saved and live in the store.' : 'Saved.', stuck && 'No one can buy it yet: put it in a pack that is live, or sell it on its own.', packNews()].filter(Boolean).join(' '));
    leave(back);
  } catch (err) {
    if (!err.expose) throw err;
    res.status(400);
    if (quiet) return res.json({ error: err.message, field: err.field, again: err.again });
    const typed = { ...existing, ...b, id: existing.id, kind, category_id: Number(b.category_id) || null };
    for (const key of ['featured', 'share_new', 'sell_alone']) typed[key] = on(b[key]);
    editForm(res, typed, { error: err.message, chosen: picked, priceText: b.price, compareText: b.compare_price });
  } finally {
    // After a mistake in the form, files that came in pieces wait for the next try, so they are not sent twice.
    await Promise.all([...files, ...images].filter((f) => saved || !f.inPieces).map((f) => fs.rm(f.path, { force: true })));
  }
}

for (const kind of ['pack', 'tool']) {
  r.get(`/${kind}s/new`, (req, res) => editForm(res, { ...blank, kind }));
  r.get(`/${kind}s/:id`, (req, res) => {
    const p = find('products', req.params.id);
    return p.kind === kind ? editForm(res, p) : res.redirect(editorOf(p));
  });
  r.post(`/${kind}s/:id`, upload, (req, res) => saveItem(kind, req, res));
}
r.get('/preview/:id', (req, res) => showProduct(req, res, catalog.productById(find('products', req.params.id).id), { preview: true }));
r.post('/delete/:id', async (req, res) => {
  const p = find('products', req.params.id);
  const how = await catalog.deleteProduct(p.id);
  done(res, `/admin/${p.kind}s`, [how === 'archived' ? `"${p.title}" has orders, so it was archived. Past buyers keep their downloads.` : `"${p.title}" was deleted.`, packNews()].filter(Boolean).join(' '));
});
r.post('/images/:id/delete', async (req, res) => {
  const img = find('product_images', req.params.id);
  await catalog.removeImage(img.id);
  done(res, `${editorOf(find('products', img.product_id))}#images`, 'Image removed.');
});
r.post('/images/:id/first', (req, res) => {
  const img = find('product_images', req.params.id);
  const { n } = db.get('SELECT MIN(sort) - 1 AS n FROM product_images WHERE product_id = ?', img.product_id);
  db.update('product_images', img.id, { sort: n });
  done(res, `${editorOf(find('products', img.product_id))}#images`, 'Cover image changed.');
});
r.post('/files/:id/delete', async (req, res) => {
  const f = find('product_files', req.params.id);
  await catalog.removeFile(f.id);
  done(res, `${editorOf(find('products', f.product_id))}#files`, 'File removed.');
});
r.get('/files/:id/download', (req, res) => {
  const f = find('product_files', req.params.id);
  res.set('Cache-Control', 'private, no-store, no-transform');
  res.download(path.join(paths.files, f.stored_name), f.original_name);
});
r.post('/samples/remove', async (req, res) => {
  const samples = db.all("SELECT id FROM products WHERE sample = 1 AND status != 'archived'");
  for (const p of samples) await catalog.deleteProduct(p.id);
  done(res, '/admin/packs', [`${u.plural(samples.length, 'sample')} removed.`, packNews()].filter(Boolean).join(' '));
});

/* ---------- Categories ---------- */

r.get('/categories', (req, res) => res.page('admin/categories', {
  title: 'Categories', categories: db.all("SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.kind = 'tool' AND p.status != 'archived') AS count FROM categories c ORDER BY sort, name"),
}));
r.post('/categories/:id', (req, res) => {
  const isNew = req.params.id === 'new';
  const id = isNew ? 0 : find('categories', req.params.id).id;
  const name = oneLine(req.body.name, 60);
  if (name.length < 2) throw new UserError('Give the category a name.');
  const row = { name, slug: catalog.uniqueSlug('categories', req.body.slug || name, id), description: oneLine(req.body.description, 240), sort: Number(req.body.sort) || 0, active: isNew ? 1 : on(req.body.active) };
  if (isNew) db.insert('categories', row); else db.update('categories', id, row);
  done(res, '/admin/categories', 'Category saved.');
});
r.post('/categories/:id/delete', (req, res) => {
  db.run('DELETE FROM categories WHERE id = ?', find('categories', req.params.id).id);
  done(res, '/admin/categories', 'Category deleted. Its tools are still in the store without a category.');
});

/* ---------- Customers ---------- */

const PEOPLE = `
  WITH people AS (
    SELECT email, name, phone, created_at FROM users WHERE role = 'customer'
    UNION ALL SELECT email, name, phone, created_at FROM orders WHERE status != 'cancelled'
  )
  SELECT LOWER(email) AS email, MAX(name) AS name, MAX(phone) AS phone, MIN(created_at) AS since,
    (SELECT COUNT(*) FROM orders o WHERE o.email = people.email AND o.status = 'paid') AS orders,
    (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.email = people.email AND o.status = 'paid') AS spent,
    EXISTS (SELECT 1 FROM users x WHERE x.email = people.email AND x.role = 'customer') AS has_account,
    EXISTS (SELECT 1 FROM users x WHERE x.email = people.email AND x.blocked = 1) AS blocked
  FROM people`;

r.get('/customers', (req, res) => {
  const q = oneLine(req.query.q, 80), p = page(req);
  const where = q ? "WHERE email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\'" : '';
  const args = q ? Array(3).fill(like(q)) : [];
  const { n } = db.get(`SELECT COUNT(*) AS n FROM (${PEOPLE} ${where} GROUP BY LOWER(email))`, ...args);
  res.page('admin/customers', {
    title: 'Customers', q, page: p, pages: Math.max(1, Math.ceil(n / PER_PAGE)), count: n, query: new URLSearchParams({ q }).toString(),
    people: db.all(`${PEOPLE} ${where} GROUP BY LOWER(email) ORDER BY spent DESC, since DESC LIMIT ? OFFSET ?`, ...args, PER_PAGE, (p - 1) * PER_PAGE),
  });
});
r.get('/customers.csv', (req, res) => sendCsv(res, 'customers', [
  ['Name', 'Email', 'Phone', 'First seen', 'Orders', 'Spent', 'Account'],
  ...db.all(`${PEOPLE} GROUP BY LOWER(email) ORDER BY spent DESC`).map((c) => [c.name, c.email, c.phone, u.day(c.since), c.orders, c.spent / 100, c.has_account ? 'Yes' : 'Guest']),
]));
r.get('/customers/view', (req, res) => {
  const address = oneLine(req.query.email, 254).toLowerCase();
  const person = db.get(`${PEOPLE} WHERE email = ? COLLATE NOCASE GROUP BY LOWER(email)`, address);
  if (!person) throw new UserError('That customer was not found.', 404);
  res.page('admin/customer', {
    title: person.name || person.email, person, account: db.get("SELECT * FROM users WHERE email = ? AND role = 'customer'", address),
    orders: db.all("SELECT o.*, (SELECT GROUP_CONCAT(title, ', ') FROM order_items WHERE order_id = o.id) AS titles FROM orders o WHERE email = ? ORDER BY id DESC", address),
  });
});
r.post('/customers/:id/block', (req, res) => {
  const user = find('users', req.params.id);
  if (user.role === 'admin') throw new UserError('Admin accounts cannot be blocked here.');
  db.update('users', user.id, { blocked: user.blocked ? 0 : 1 });
  if (!user.blocked) auth.endAllSessions(user.id);
  done(res, `/admin/customers/view?email=${encodeURIComponent(user.email)}`, user.blocked ? 'Account unblocked.' : 'Account blocked and signed out.');
});

/* ---------- Coupons ---------- */

r.get('/coupons', (req, res) => res.page('admin/coupons', {
  title: 'Coupons', today: u.day(),
  coupons: db.all(`SELECT c.*, (SELECT COUNT(*) FROM orders o WHERE o.coupon_code = c.code AND o.status IN ('paid','review')) AS uses,
    (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.coupon_code = c.code AND o.status = 'paid') AS revenue FROM coupons c ORDER BY active DESC, id DESC`),
}));
r.post('/coupons/new', (req, res) => {
  const b = req.body;
  const code = oneLine(b.code, 30).toUpperCase();
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new UserError('Use 3 to 30 letters or numbers for the code, with no spaces.');
  if (db.get('SELECT 1 FROM coupons WHERE code = ?', code)) throw new UserError(`There is already a coupon called ${code}.`);
  const type = b.type === 'fixed' ? 'fixed' : 'percent';
  const value = type === 'fixed' ? u.parseRupees(b.value) : Number(b.value);
  if (!Number.isInteger(value) || value < 1 || (type === 'percent' && value > 100)) throw new UserError(type === 'percent' ? 'The percentage must be a whole number from 1 to 100.' : 'Enter how many rupees to take off.');
  const d = (v) => (/^\d{4}-\d\d-\d\d$/.test(v || '') ? v : null);
  if (d(b.starts_on) && d(b.ends_on) && b.ends_on < b.starts_on) throw new UserError('The end date is before the start date.');
  db.insert('coupons', { code, type, value, min_total: u.parseRupees(b.min_total), max_uses: Number(b.max_uses) > 0 ? Math.floor(Number(b.max_uses)) : null, once_per_customer: on(b.once_per_customer), starts_on: d(b.starts_on), ends_on: d(b.ends_on), created_at: now() });
  done(res, '/admin/coupons', `Coupon ${code} is ready.`);
});
r.post('/coupons/:id/toggle', (req, res) => {
  const c = find('coupons', req.params.id);
  db.update('coupons', c.id, { active: c.active ? 0 : 1 });
  done(res, '/admin/coupons', `${c.code} is now ${c.active ? 'off' : 'on'}.`);
});
r.post('/coupons/:id/delete', (req, res) => {
  const c = find('coupons', req.params.id);
  db.run('DELETE FROM coupons WHERE id = ?', c.id);
  done(res, '/admin/coupons', `${c.code} was deleted.`);
});

/* ---------- Reviews and messages ---------- */

r.get('/reviews', (req, res) => res.page('admin/reviews', {
  title: 'Reviews',
  reviews: db.all(`SELECT r.*, p.title AS product_title, p.slug, p.kind, o.id AS order_id, o.number FROM reviews r JOIN products p ON p.id = r.product_id
    JOIN order_items oi ON oi.id = r.order_item_id JOIN orders o ON o.id = oi.order_id ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 300`),
}));
r.post('/reviews/:id', (req, res) => {
  const review = find('reviews', req.params.id);
  const status = ['approved', 'hidden', 'pending'].includes(req.body.status) ? req.body.status : review.status;
  db.update('reviews', review.id, { status, reply: clean(req.body.reply, 1000) });
  done(res, '/admin/reviews', status === 'approved' ? 'Review is showing on the product page.' : 'Review saved.');
});

r.get('/messages', (req, res) => res.page('admin/messages', {
  title: 'Messages', messages: db.all("SELECT * FROM messages ORDER BY (status = 'new') DESC, id DESC LIMIT 300"),
  subscribers: db.get('SELECT COUNT(*) AS n FROM subscribers').n,
}));
r.post('/messages/:id', (req, res) => {
  const m = find('messages', req.params.id);
  if (req.body.delete) db.run('DELETE FROM messages WHERE id = ?', m.id);
  else db.update('messages', m.id, { status: m.status === 'new' ? 'done' : 'new' });
  done(res, '/admin/messages', req.body.delete ? 'Message deleted.' : 'Updated.');
});
r.get('/subscribers.csv', (req, res) => sendCsv(res, 'subscribers', [
  ['Email', 'Joined', 'Unsubscribe link'],
  ...db.all('SELECT * FROM subscribers ORDER BY id').map((s) => [s.email, u.day(s.created_at), `${config.baseUrl}/unsubscribe/${s.token}`]),
]));

/* ---------- Pages and questions ---------- */

r.get('/content', (req, res) => res.page('admin/content', { title: 'Pages and FAQ', list: db.all('SELECT * FROM pages ORDER BY sort, id'), faqs: db.all('SELECT * FROM faqs ORDER BY sort, id') }));
r.get('/content/pages/:id', (req, res) => res.page('admin/page-edit', { title: 'Edit page', item: req.params.id === 'new' ? { id: 0, title: '', slug: '', body: '', sort: 10 } : find('pages', req.params.id) }));
r.post('/content/pages/:id', (req, res) => {
  const isNew = req.params.id === 'new';
  const item = isNew ? { id: 0, slug: '' } : find('pages', req.params.id);
  const title = oneLine(req.body.title, 100);
  if (title.length < 2) throw new UserError('Give the page a title.');
  // The address of an existing page stays fixed, because payment gateways and the footer link to it.
  const row = { title, slug: isNew ? catalog.uniqueSlug('pages', title) : item.slug, body: clean(req.body.body, 60_000), sort: Number(req.body.sort) || 0, updated_at: now() };
  if (isNew) db.insert('pages', row); else db.update('pages', item.id, row);
  done(res, '/admin/content', 'Page saved.');
});
r.post('/content/pages/:id/delete', (req, res) => {
  db.run('DELETE FROM pages WHERE id = ?', find('pages', req.params.id).id);
  done(res, '/admin/content', 'Page deleted.');
});
r.post('/content/faqs/:id', (req, res) => {
  if (req.body.delete) {
    db.run('DELETE FROM faqs WHERE id = ?', find('faqs', req.params.id).id);
    return done(res, '/admin/content#faq', 'Question deleted.');
  }
  const row = { question: oneLine(req.body.question, 200), answer: clean(req.body.answer, 2000), sort: Number(req.body.sort) || 0 };
  if (!row.question || !row.answer) throw new UserError('Write both a question and an answer.');
  if (req.params.id === 'new') db.insert('faqs', row); else db.update('faqs', find('faqs', req.params.id).id, row);
  done(res, '/admin/content#faq', 'Question saved.');
});

/* ---------- Settings ---------- */

r.get('/settings', (req, res) => res.page('admin/settings', {
  title: 'Settings', s: settings(), states: STATES, themes: THEMES,
  razorpay: { ready: razorpayReady(), live: config.razorpay.keyId.startsWith('rzp_live_'), webhook: Boolean(config.razorpay.webhookSecret) },
  smtp: { ready: smtpReady(), host: config.smtp.host, from: config.smtp.from },
  mail: db.all('SELECT * FROM email_log ORDER BY id DESC LIMIT 15'),
  warnDataDir: config.production && config.dataDirIsDefault,
}));

r.get('/backup', async (req, res) => {
  const zip = await backup();
  res.attachment(zip.name).type('application/zip').set({ 'Cache-Control': 'private, no-store, no-transform', 'Content-Length': String(zip.size) });
  if (req.method === 'HEAD') { zip.stream.destroy(); return res.end(); }
  pipeline(zip.stream, res, (err) => { if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('Backup failed:', err.message); });
});

const CHECKBOXES = { payments: ['upi_enabled'], tax: ['gst_enabled'] };
r.post('/settings/:section', async (req, res) => {
  const { section } = req.params, b = req.body;
  if (section === 'password') {
    if (!(await auth.verifyPassword(b.current || '', req.admin.password_hash))) throw new UserError('Your current password is not right.');
    db.update('users', req.admin.id, { password_hash: await auth.hashPassword(b.password || '') });
    auth.endAllSessions(req.admin.id);
    auth.startSession(res, req.admin, 'admin');
    return done(res, '/admin/settings#password', 'Password changed. Other devices have been signed out.');
  }
  if (section === 'test-email') {
    const to = u.email(b.to || req.admin.email);
    if (!(await sendMail(to, 'Test email from your store', 'test'))) throw new UserError('The test email was not sent. See the reason in the email log below.');
    return done(res, '/admin/settings#email', `Test email sent to ${to}.`);
  }
  const values = {};
  for (const key of Object.keys(defaults)) if (key in b) values[key] = key === 'address' || key === 'hero_text' ? clean(b[key], 500) : oneLine(b[key], 300);
  for (const key of CHECKBOXES[section] || []) values[key] = b[key] ? '1' : '0';
  if ('theme' in values && !THEMES[values.theme]) throw new UserError('Choose one of the colour themes.');
  if ('store_name' in values && !values.store_name) throw new UserError('The store needs a name.');
  for (const key of ['support_email', 'notify_email']) if (values[key]) values[key] = u.email(values[key]);
  for (const key of ['instagram', 'youtube', 'linkedin']) if (values[key]) values[key] = u.url(values[key], 'Social links');
  if (values.upi_enabled === '1' && !/^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(values.upi_id || '')) throw new UserError('Enter a valid UPI ID, like yourname@okhdfcbank.');
  if (values.gst_enabled === '1') {
    values.gstin = values.gstin.toUpperCase();
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(values.gstin)) throw new UserError('Enter your 15-character GSTIN before turning GST on.');
    if (!STATES.includes(values.seller_state)) throw new UserError('Choose the state you are registered in.');
    if (!(Number(values.gst_rate) > 0 && Number(values.gst_rate) <= 40)) throw new UserError('Enter a GST rate between 1 and 40.');
  }
  if ('invoice_prefix' in values && !/^[A-Za-z0-9-]{1,4}$/.test(values.invoice_prefix)) throw new UserError('The invoice prefix can be up to 4 letters or numbers.');
  for (const key of ['download_limit', 'download_days']) if (key in values && !/^\d{1,4}$/.test(values[key])) throw new UserError('Use a whole number. 0 means no limit.');
  saveSettings(values);
  done(res, `/admin/settings#${section}`, 'Settings saved.');
});

export default r;
