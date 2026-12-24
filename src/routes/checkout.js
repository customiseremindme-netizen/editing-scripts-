import path from 'node:path';
import { pipeline } from 'node:stream';
import { Router } from 'express';
import QRCode from 'qrcode';
import { db } from '../db.js';
import { config, paths } from '../config.js';
import { settings, STATES, OUTSIDE_INDIA } from '../settings.js';
import { themeOf } from '../themes.js';
import { now, clean, oneLine, UserError, email as parseEmail, lines, money, pageOf, sha256 } from '../util.js';
import * as catalog from '../services/catalog.js';
import * as orders from '../services/orders.js';
import { bundle } from '../services/bundle.js';
import * as rp from '../services/razorpay.js';
import { sendMail } from '../mailer.js';
import { rateLimit } from '../security.js';

const r = Router();
const checkoutLimit = rateLimit({ windowMs: 10 * 60_000, max: 20 });
const lookupLimit = rateLimit({ windowMs: 15 * 60_000, max: 6 });
const jar = { httpOnly: true, sameSite: 'lax', secure: config.https };

const setCart = (res, ids) => (ids.length ? res.cookie('cart', ids.join('.'), { ...jar, maxAge: 30 * 86400_000 }) : res.clearCookie('cart', jar));

/**
 * What is being bought, with live prices: one product from its own /buy link, or everything in the cart.
 * A coupon that has stopped working is dropped with a reason.
 */
function basket(req) {
  const only = req.params.slug;
  const products = catalog.purchasable(only ? [catalog.productBySlug(only)?.id ?? 0] : req.cart);
  const subtotal = products.reduce((s, p) => s + p.price, 0);
  let price = { subtotal, discount: 0, total: subtotal, code: null }, couponError = '';
  if (req.cookies.coupon && subtotal) {
    try { price = orders.priceWithCoupon(subtotal, req.cookies.coupon, req.user?.email); } catch (e) { couponError = e.message; }
  }
  return { products, price, couponError, self: only ? `/buy/${only}` : '/checkout', bigger: catalog.biggerPack(products, subtotal) };
}

/** After a purchase, takes out of the cart whatever the buyer now has. */
function clearBought(req, res, order) {
  const have = new Set(db.all('SELECT x.product_id AS id FROM order_item_products x JOIN order_items oi ON oi.id = x.order_item_id WHERE oi.order_id = ?', order.id).map((x) => x.id));
  if (req.cart.length) setCart(res, catalog.purchasable(req.cart).filter((p) => !catalog.contents(p).every((id) => have.has(id))).map((p) => p.id));
  res.clearCookie('coupon', jar);
}

r.get('/cart', (req, res) => {
  const state = basket(req);
  // Forget anything that has gone off sale, so the number in the header matches what is listed.
  if (state.products.length !== req.cart.length) {
    setCart(res, state.products.map((p) => p.id));
    res.locals.cartCount = state.products.length;
  }
  res.page('store/cart', { title: 'Your cart', noindex: true, ...state });
});

r.post('/cart/add', (req, res) => {
  const [product] = catalog.purchasable([Number(req.body.product) || 0]);
  if (!product) throw new UserError('That is not on sale at the moment.', 404);
  const { ids, note } = catalog.addToCart(req.cart, product);
  setCart(res, ids);
  if (note) res.flash('ok', note);
  res.redirect(303, '/cart');
});
r.post('/cart/remove', (req, res) => {
  setCart(res, req.cart.filter((id) => id !== Number(req.body.product)));
  res.redirect(303, '/cart');
});
r.post('/coupon', rateLimit({ windowMs: 10 * 60_000, max: 30 }), (req, res) => {
  const to = /^\/(cart|checkout|buy\/[a-z0-9-]+)$/.test(req.body.to) ? req.body.to : '/cart';
  if (req.body.remove) { res.clearCookie('coupon', jar); return res.redirect(303, to); }
  req.params.slug = /^\/buy\/(.+)$/.exec(to)?.[1];
  const price = orders.priceWithCoupon(basket(req).price.subtotal, req.body.code, req.user?.email);
  if (!price.code) throw new UserError('Enter a coupon code.');
  res.cookie('coupon', price.code, { ...jar, maxAge: 7 * 86400_000 });
  res.flash('ok', `Coupon ${price.code} applied.`);
  res.redirect(303, to);
});

/* ---------- Checkout ---------- */

function showCheckout(req, res, next, extra = {}) {
  const state = basket(req);
  if (!state.products.length) {
    // A tool that only comes in packs still has a page that says which ones.
    const p = req.params.slug && catalog.productBySlug(req.params.slug);
    if (p) return p.status === 'published' ? res.redirect(pageOf(p)) : next();
    return req.params.slug ? next() : res.redirect('/cart');
  }
  const last = req.user && db.get('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1', req.user.id);
  res.page('store/checkout', {
    title: 'Checkout', noindex: true, ...state, methods: orders.paymentMethods(), states: STATES, outsideIndia: OUTSIDE_INDIA, error: '',
    owned: req.user && state.products.length === 1 ? catalog.ownedBy(req.user.id, state.products[0]) : null,
    values: { name: req.user?.name || '', email: req.user?.email || '', phone: req.user?.phone || '', state: last?.state || '', company: last?.company || '', gstin: last?.gstin || '' },
    ...extra,
  });
}

async function placeOrder(req, res, next) {
  const { products, price } = basket(req);
  if (!products.length) return res.redirect(303, '/cart');
  const free = price.total === 0;
  let order;
  try {
    const methods = orders.paymentMethods();
    const method = free ? 'free' : methods.find((m) => m.id === req.body.method)?.id;
    if (!method) throw new UserError(methods.length ? 'Choose how you would like to pay.' : 'This store cannot take payments yet. Please contact us to buy.');
    if (!free && ![...STATES, OUTSIDE_INDIA].includes(req.body.state)) throw new UserError('Choose your state. It goes on the invoice.');
    if (!free && !req.body.agree) throw new UserError('Please accept the terms and refund policy to continue.');
    if (Number(req.body.expected) !== price.total) throw new UserError(`The total has changed to ${money(price.total)}. Please check it and continue.`);
    order = orders.createOrder({ products, customer: req.body, userId: req.user?.id, couponCode: price.code, method });
    if (order.total === 0) orders.markPaid(order.id, { method: 'free', note: 'Free order, no payment needed' });
    else if (method === 'razorpay') {
      const gateway = await rp.createGatewayOrder(order);
      db.update('orders', order.id, { gateway_order_id: gateway.id });
    }
  } catch (err) {
    if (order && order.total > 0) db.update('orders', order.id, { status: 'cancelled' });
    if (!err.expose) throw err;
    res.status(err.status || 400);
    return showCheckout(req, res, next, { error: err.message, values: req.body, chosen: req.body.method });
  }
  if (order.total === 0) { clearBought(req, res, order); return res.redirect(303, `/order/${order.token}`); }
  res.redirect(303, `/pay/${order.token}`);
}

r.get('/checkout', (req, res, next) => showCheckout(req, res, next));
r.post('/checkout', checkoutLimit, placeOrder);
// The pack picker on the home page is a plain form, so it works before any script has loaded.
r.get('/buy', (req, res) => res.redirect(`/buy/${encodeURIComponent(oneLine(req.query.pack, 100)) || 'none'}`));
r.get('/buy/:slug', (req, res, next) => showCheckout(req, res, next));
r.post('/buy/:slug', checkoutLimit, placeOrder);

function payable(req, res, next) {
  req.order = orders.orderByToken(req.params.token);
  if (!req.order) return next('router');
  if (['paid', 'refunded'].includes(req.order.status)) { clearBought(req, res, req.order); return res.redirect(303, `/order/${req.order.token}`); }
  if (req.order.status === 'cancelled') throw new UserError('This order was cancelled. Please start a new one.', 410);
  next();
}

r.get('/pay/:token', payable, async (req, res) => {
  const order = req.order, s = settings();
  const data = { title: 'Payment', noindex: true, order, items: orders.orderItems(order.id) };
  if (order.payment_method === 'upi') {
    const link = `upi://pay?${new URLSearchParams({ pa: s.upi_id, pn: s.upi_name || s.store_name, am: (order.total / 100).toFixed(2), cu: 'INR', tn: order.number }).toString().replace(/\+/g, '%20')}`;
    data.upi = { link, id: s.upi_id, name: s.upi_name || s.store_name, qr: await QRCode.toString(link, { type: 'svg', margin: 0 }) };
  }
  if (order.payment_method === 'razorpay') {
    data.gateway = {
      key: config.razorpay.keyId, amount: order.total, currency: 'INR', order_id: order.gateway_order_id, name: s.store_name,
      description: `Order ${order.number}`, theme: { color: themeOf(s.theme).bg }, prefill: { name: order.name, email: order.email, contact: order.phone },
    };
  }
  res.page('store/pay', data);
});

r.post('/pay/:token/razorpay', payable, async (req, res) => {
  const { razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
  if (!req.order.gateway_order_id || !rp.validCheckoutSignature(req.order.gateway_order_id, paymentId, signature)) {
    throw new UserError('We could not verify that payment. If money left your account, contact us with your order number.');
  }
  // The signature proves the payment is real. Razorpay's own record decides whether it is complete.
  await orders.reconcile(req.order).catch((e) => console.error('Reconcile failed:', e.message));
  clearBought(req, res, req.order);
  res.redirect(303, `/order/${req.order.token}`);
});

r.post('/pay/:token/upi', payable, (req, res) => {
  if (req.order.payment_method !== 'upi') throw new UserError('This order uses another payment method.');
  orders.submitUpiReference(req.order, req.body.reference);
  clearBought(req, res, req.order);
  res.redirect(303, `/order/${req.order.token}`);
});

r.post('/pay/:token/test', payable, (req, res) => {
  if (!config.testPayments || req.order.payment_method !== 'test') throw new UserError('Test payments are turned off.', 403);
  orders.markPaid(req.order.id, { method: 'test', note: 'Test payment, no money moved' });
  clearBought(req, res, req.order);
  res.redirect(303, `/order/${req.order.token}`);
});

/** Razorpay calls this even when the buyer closes the tab before returning to the store. */
export function webhook(req, res) {
  if (!rp.validWebhookSignature(req.body, req.get('x-razorpay-signature'))) return res.status(400).send('Bad signature');
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.status(400).send('Bad body'); }
  const payment = event.payload?.payment?.entity;
  const order = payment?.order_id && db.get('SELECT * FROM orders WHERE gateway_order_id = ?', payment.order_id);
  if (order) {
    if (event.event === 'payment.captured' || event.event === 'order.paid') orders.acceptGatewayPayment(order, payment);
    if (event.event === 'refund.processed' && payment.amount_refunded >= payment.amount) {
      orders.markRefunded(order.id, `Refund completed in Razorpay, ${event.payload.refund?.entity?.id || ''}. Downloads turned off.`);
    }
  }
  res.send('ok');
}

/* ---------- After purchase ---------- */

r.get('/order/:token', async (req, res, next) => {
  let order = orders.orderByToken(req.params.token);
  if (!order) return next();
  if (order.status === 'pending' && order.gateway_order_id) order = await orders.reconcile(order).catch(() => order);
  // Holding the private link and being signed in with the same address is proof enough to file it in the account.
  if (req.user && !order.user_id && order.email.toLowerCase() === req.user.email.toLowerCase()) db.update('orders', order.id, { user_id: req.user.id });
  const items = orders.orderItems(order.id);
  for (const part of items.flatMap((i) => i.parts)) part.changes = lines(part.changelog);
  res.page('store/order', { title: `Order ${order.number}`, noindex: true, order, items });
});

r.get('/order/:token/invoice', (req, res, next) => {
  const order = orders.orderByToken(req.params.token);
  if (!order || !order.invoice_number) return next();
  res.page('store/invoice', { layout: 'store/invoice-layout', title: `Invoice ${order.invoice_number}`, order, items: orders.orderItems(order.id), seller: JSON.parse(order.seller) });
});

r.post('/order/:token/review', rateLimit({ windowMs: 60 * 60_000, max: 20 }), (req, res, next) => {
  const order = orders.orderByToken(req.params.token);
  const item = order?.status === 'paid' && db.get('SELECT * FROM order_items WHERE id = ? AND order_id = ? AND product_id IS NOT NULL', Number(req.body.item) || 0, order.id);
  if (!item) return next();
  const rating = Number(req.body.rating);
  if (![1, 2, 3, 4, 5].includes(rating)) throw new UserError('Choose a star rating.');
  db.run(
    `INSERT INTO reviews (product_id, order_item_id, name, rating, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(order_item_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, name = excluded.name, status = 'pending'`,
    item.product_id, item.id, oneLine(req.body.name || order.name, 60), rating, clean(req.body.body, 1500), now());
  res.flash('ok', 'Thank you. Your review will appear once we have checked it.');
  res.redirect(303, `/order/${order.token}`);
});

// Bought files are sent exactly as they are. Compressing them on the way would hide their size and stop a broken download from carrying on.
const AS_IS = 'private, no-store, no-transform';

r.get('/download/:token/:file', (req, res, next) => {
  const { item, file } = orders.findDownload(req.params.token, req.params.file, req.ip);
  res.set({ 'Cache-Control': AS_IS, ETag: `"${sha256(file.stored_name).slice(0, 32)}"` });
  res.download(path.join(paths.files, file.stored_name), file.original_name, (err) => {
    if (err && !res.headersSent) next(new UserError('That file could not be read. Please contact us.', 500));
  });
  if (req.method === 'GET') orders.recordDownload(item, file, req.ip);
});

/** The bytes of a stream from one position up to and including another. */
async function* between(stream, first, last) {
  let at = 0;
  for await (const chunk of stream) {
    if (at + chunk.length > first) yield chunk.subarray(Math.max(0, first - at), last + 1 - at);
    at += chunk.length;
    if (at > last) return;
  }
}

/** Everything in one order line as a single ZIP, one folder per tool. A broken download can ask for just the rest. */
r.get('/download/:token', async (req, res) => {
  const item = orders.findBundle(req.params.token, req.ip);
  const zip = await bundle(item);
  const sameZip = [undefined, zip.tag].includes(req.headers['if-range']);
  const wanted = sameZip ? req.range(zip.size) : undefined;
  let first = 0, last = zip.size - 1;
  res.attachment(zip.name).type('application/zip').set({ 'Cache-Control': AS_IS, 'Accept-Ranges': 'bytes', ETag: zip.tag });
  if (wanted === -1) { zip.stream.destroy(); return res.status(416).set('Content-Range', `bytes */${zip.size}`).end(); }
  if (wanted?.length === 1) {
    [{ start: first, end: last }] = wanted;
    res.status(206).set('Content-Range', `bytes ${first}-${last}/${zip.size}`);
  }
  res.set('Content-Length', String(last - first + 1));
  if (req.method === 'HEAD') { zip.stream.destroy(); return res.end(); }
  orders.recordDownload(item, null, req.ip);
  pipeline(between(zip.stream, first, last), res, (err) => { if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('ZIP failed:', err.message); });
});

r.get('/find-order', (req, res) => res.page('store/find-order', { title: 'Find my order', noindex: true }));
r.post('/find-order', lookupLimit, (req, res) => {
  const address = parseEmail(req.body.email);
  const found = db.all("SELECT * FROM orders WHERE email = ? AND status = 'paid' ORDER BY id DESC LIMIT 20", address);
  if (found.length) sendMail(address, 'Your order links', 'order-links', { orders: found });
  // Same answer either way, so the form cannot be used to check who has bought something.
  res.flash('ok', `If there are orders for ${address}, we have emailed the download links.`);
  res.redirect(303, '/find-order');
});

export default r;
