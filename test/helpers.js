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
  RAZORPAY_API_BASE: `http://127.0.0.1:${fake.address().port}`, TEST_PAYMENTS: '', STORE_TIMEZONE: 'Asia/Kolkata',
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
export function makeProduct({ price = 49900, status = 'published', files = 1, ...rest } = {}) {
  n += 1;
  const at = new Date().toISOString();
  const id = db.insert('products', { slug: `product-${n}`, title: `Product ${n}`, price, status, created_at: at, updated_at: at, ...rest });
  for (let i = 0; i < files; i++) {
    const stored = `file-${n}-${i}`;
    fs.writeFileSync(path.join(paths.files, stored), `contents of ${stored}`);
    db.insert('product_files', { product_id: id, original_name: `tool-${n}-${i}.jsx`, stored_name: stored, size: 20, created_at: at });
  }
  return db.get('SELECT * FROM products WHERE id = ?', id);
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
