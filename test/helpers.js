import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-test-'));

/* A stand-in for Razorpay that remembers orders and payments. */
export const gateway = { orders: new Map(), payments: new Map(), refunds: [], captures: [], down: false };
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (gateway.down) return send(500, { error: { description: 'Server error' } });
    const data = body ? JSON.parse(body) : {};
    let m;
    if (req.method === 'POST' && req.url === '/orders') {
      const order = { id: `order_${crypto.randomBytes(6).toString('hex')}`, ...data };
      gateway.orders.set(order.id, order);
      return send(200, order);
    }
    if ((m = /^\/orders\/([^/]+)\/payments$/.exec(req.url))) return send(200, { items: [...gateway.payments.values()].filter((p) => p.order_id === m[1]) });
    if ((m = /^\/payments\/([^/]+)\/capture$/.exec(req.url))) {
      const p = gateway.payments.get(m[1]);
      p.status = 'captured';
      gateway.captures.push(p.id);
      return send(200, p);
    }
    if ((m = /^\/payments\/([^/]+)\/refund$/.exec(req.url))) {
      gateway.refunds.push({ payment: m[1], ...data });
      return send(200, { id: 'rfnd_1' });
    }
    send(404, { error: { description: 'Not found' } });
  });
});
await new Promise((r) => fake.listen(0, r));

Object.assign(process.env, {
  NODE_ENV: 'test', DATA_DIR: dataDir, ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'owner-password',
  RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: 'secret', RAZORPAY_WEBHOOK_SECRET: 'hook-secret',
  RAZORPAY_API_BASE: `http://127.0.0.1:${fake.address().port}`, TEST_PAYMENTS: '', STORE_TIMEZONE: 'Asia/Kolkata', TRUST_PROXY: '1',
});

export const { db } = await import('../src/db.js');
const { bootstrap } = await import('../src/bootstrap.js');
const { createApp } = await import('../src/app.js');
const { paths } = await import('../src/config.js');
await bootstrap();
const server = createApp().listen(0);
await new Promise((r) => server.once('listening', r));
export const base = `http://127.0.0.1:${server.address().port}`;

export async function stop() {
  server.closeAllConnections();
  fake.closeAllConnections();
  await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => fake.close(r))]);
  await new Promise((r) => setTimeout(r, 100)); // let queued emails finish writing
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

/** A tiny browser: keeps cookies and does not follow redirects. */
export class Browser {
  jar = new Map();
  async request(url, { method = 'GET', form, headers = {}, body } = {}) {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form ? { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } : {}), ...headers },
      body: form ? new URLSearchParams(form) : body,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const gone = attrs.some((a) => /expires=thu, 01 jan 1970/i.test(a));
      if (gone) this.jar.delete(pair.slice(0, i)); else this.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return { status: res.status, to: res.headers.get('location'), headers: res.headers, text: await res.text() };
  }
  get(url, headers) { return this.request(url, { headers }); }
  post(url, form = {}, headers) { return this.request(url, { method: 'POST', form, headers }); }
  flash() { return this.jar.has('flash') ? JSON.parse(decodeURIComponent(this.jar.get('flash'))) : null; }
}

let n = 0;
/** A tool that is also sold on its own, with one file, unless told otherwise. */
export function makeProduct({ price = 49900, status = 'published', files = 1, ...rest } = {}) {
  n += 1;
  const at = new Date().toISOString();
  const id = db.insert('products', { slug: `product-${n}`, title: `Product ${n}`, price, status, sell_alone: 1, created_at: at, updated_at: at, ...rest });
  for (let i = 0; i < files; i++) {
    const stored = `file-${n}-${i}`;
    fs.writeFileSync(path.join(paths.files, stored), `contents of ${stored}`);
    db.insert('product_files', { product_id: id, original_name: `tool-${n}-${i}.jsx`, stored_name: stored, size: 20, created_at: at });
  }
  return db.get('SELECT * FROM products WHERE id = ?', id);
}

export function makePack(tools, { price = 99900, ...rest } = {}) {
  const pack = makeProduct({ kind: 'pack', price, files: 0, ...rest });
  for (const t of tools) db.insert('pack_items', { pack_id: pack.id, product_id: t.id });
  return pack;
}

export const buyer = { email: 'buyer@example.com', name: 'Test Buyer', phone: '9555501234', state: 'Tamil Nadu', agree: '1' };

/** Puts products in a cart and checks out. Returns the browser and the new order. */
export async function checkout(products, { browser = new Browser(), method = 'razorpay', ...fields } = {}) {
  for (const p of products) await browser.post('/cart/add', { product: p.id });
  const total = fields.expected ?? products.reduce((s, p) => s + p.price, 0);
  const res = await browser.post('/checkout', { ...buyer, method, expected: total, ...fields });
  const token = /\/(?:pay|order)\/([\w-]+)$/.exec(res.to || '')?.[1];
  return { browser, res, order: token && db.get('SELECT * FROM orders WHERE token = ?', token) };
}

export function pay(order, { status = 'captured', amount = order.total } = {}) {
  const p = { id: `pay_${crypto.randomBytes(6).toString('hex')}`, order_id: order.gateway_order_id, status, amount, currency: 'INR', method: 'upi' };
  gateway.payments.set(p.id, p);
  return p;
}
export const sign = (text, secret) => crypto.createHmac('sha256', secret).update(text).digest('hex');
export function hook(event, payment, secret = 'hook-secret', extra = {}) {
  const body = JSON.stringify({ event, payload: { payment: { entity: payment }, ...extra } });
  return new Browser().request('/webhooks/razorpay', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': sign(body, secret) } });
}
export const reload = (order) => db.get('SELECT * FROM orders WHERE id = ?', order.id);
export const items = (order) => db.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', order.id);
export const fileOf = (product) => db.get('SELECT * FROM product_files WHERE product_id = ?', product.id);
export const row = (id) => db.get('SELECT * FROM products WHERE id = ?', id);

/** What is inside an uncompressed ZIP, by name. */
export function unzip(zip) {
  const out = new Map();
  for (let at = zip.readUInt32LE(zip.length - 6); zip.readUInt32LE(at) === 0x02014b50;) {
    const [name, extra, note] = [28, 30, 32].map((n) => zip.readUInt16LE(at + n));
    const head = zip.readUInt32LE(at + 42), start = head + 30 + zip.readUInt16LE(head + 26) + zip.readUInt16LE(head + 28);
    out.set(zip.toString('utf8', at + 46, at + 46 + name), zip.subarray(start, start + zip.readUInt32LE(at + 24)));
    at += 46 + name + extra + note;
  }
  return out;
}

/** Makes every download so far look old, because trying again within a few hours is not counted. */
export const nextDay = () => db.run("UPDATE downloads SET created_at = '2026-01-01T00:00:00.000Z'");

/** Buys and pays, and returns a way to try the order's download links. */
export async function buy(products, options) {
  const bought = await checkout(products, options);
  if (bought.order.status !== 'paid') await hook('payment.captured', pay(bought.order));
  const [line] = items(bought.order);
  const get = async (file = '') => (await bought.browser.get(`/download/${line.download_token}${file && `/${file.id}`}`)).status;
  return { ...bought, order: reload(bought.order), line, get };
}

/** Sends the admin's pack or tool form, which carries files. */
export async function saveItem(to, fields, { files = {}, quiet = false } = {}) {
  const b = await adminBrowser();
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) form.append(k, one);
  for (const [k, [data, name]] of Object.entries(files)) form.append(k, new Blob([data]), name);
  const cookie = [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const res = await fetch(`${base}/admin/${to}`, { method: 'POST', redirect: 'manual', body: form, headers: { cookie, 'sec-fetch-site': 'same-origin', ...(quiet ? { 'x-save': '1' } : {}) } });
  const text = await res.text();
  const said = res.headers.getSetCookie().map((c) => /^flash=([^;]+)/.exec(c)?.[1]).find(Boolean);
  const json = quiet ? JSON.parse(text) : null;
  return { status: res.status, text, json, id: Number(/\/admin\/(?:tools|packs)\/(\d+)$/.exec(res.headers.get('location') || json?.to || '')?.[1]) || null, says: said ? JSON.parse(decodeURIComponent(said)).text : '' };
}

let admin;
/** One shared admin session, so the sign-in limiter is not used up by the tests. */
export async function adminBrowser() {
  if (admin) return admin;
  const b = new Browser();
  const res = await b.post('/admin/login', { email: 'owner@example.com', password: 'owner-password' });
  if (res.to !== '/admin') throw new Error('Admin sign-in failed');
  admin = b;
  return b;
}
