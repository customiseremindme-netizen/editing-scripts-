import crypto from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { settings } from '../settings.js';
import { now, token, day, UserError, oneLine, money, email as parseEmail } from '../util.js';
import { sendMail, notifyOwner } from '../mailer.js';
import { contents } from './catalog.js';
import * as rp from './razorpay.js';

export const STATUS_LABELS = { pending: 'Unpaid', review: 'Check payment', paid: 'Paid', refunded: 'Refunded', cancelled: 'Cancelled' };
export const METHOD_LABELS = { razorpay: 'Razorpay', upi: 'UPI transfer', free: 'Free', test: 'Test payment', manual: 'Added by admin' };

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const orderNumber = () => 'ORD-' + Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

export const orderById = (id) => db.get('SELECT * FROM orders WHERE id = ?', id);
export const orderByToken = (t) => db.get('SELECT * FROM orders WHERE token = ?', String(t));
export const orderEvents = (id) => db.all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id DESC', id);
export const addEvent = (orderId, text) => db.insert('order_events', { order_id: orderId, text, created_at: now() });

/** Lines of an order. Each has "parts": everything it unlocks, the pack's own files first and then tool by tool. */
export function orderItems(orderId) {
  const items = db.all(
    `SELECT oi.*, p.slug, p.kind, p.version, COALESCE(p.category_id, 0) AS tone,
      (SELECT filename FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image,
      (SELECT rating FROM reviews r WHERE r.order_item_id = oi.id) AS my_rating
     FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.id`, orderId);
  for (const item of items) {
    item.parts = db.all(
      `SELECT p.id, p.title, p.subtitle, p.slug, p.kind, p.status, p.version, p.changelog, p.works_with, c.name AS category_name, c.slug AS category_slug, COALESCE(c.id, 0) AS tone,
        (SELECT filename FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image
       FROM order_item_products x JOIN products p ON p.id = x.product_id LEFT JOIN categories c ON c.id = p.category_id
       WHERE x.order_item_id = ? ORDER BY (p.kind = 'pack') DESC, COALESCE(c.sort, 999), p.id`, item.id);
    for (const part of item.parts) {
      part.files = db.all(
        `SELECT f.id, f.original_name, f.stored_name, f.size, COALESCE(d.n, 0) AS downloaded FROM product_files f
         LEFT JOIN download_counts d ON d.file_id = f.id AND d.order_item_id = ? WHERE f.product_id = ? ORDER BY f.id`, item.id, part.id);
    }
    item.tools = item.parts.filter((p) => p.kind === 'tool');
    item.files = item.parts.flatMap((p) => p.files);
  }
  return items;
}

/* ---------- Coupons ---------- */

export function priceWithCoupon(subtotal, code, customerEmail = '') {
  const none = { subtotal, discount: 0, total: subtotal, code: null };
  const wanted = oneLine(code, 40);
  if (!wanted) return none;
  const c = db.get('SELECT * FROM coupons WHERE code = ?', wanted);
  const today = day();
  if (!c || !c.active || (c.starts_on && today < c.starts_on)) throw new UserError('That coupon code is not valid.');
  if (c.ends_on && today > c.ends_on) throw new UserError('That coupon has expired.');
  if (subtotal < c.min_total) throw new UserError(`This coupon needs a cart of ${money(c.min_total)} or more.`);
  if (c.max_uses) {
    const { n } = db.get("SELECT COUNT(*) AS n FROM orders WHERE coupon_code = ? AND status IN ('paid','review')", c.code);
    if (n >= c.max_uses) throw new UserError('That coupon has been fully used.');
  }
  if (c.once_per_customer && customerEmail) {
    if (db.get("SELECT 1 FROM orders WHERE coupon_code = ? AND email = ? AND status IN ('paid','review')", c.code, customerEmail)) {
      throw new UserError('You have already used this coupon.');
    }
  }
  // Percentages round to the nearest rupee so totals stay tidy.
  let discount = c.type === 'percent' ? Math.round((subtotal * c.value) / 100 / 100) * 100 : c.value;
  discount = Math.min(discount, subtotal);
  // Gateways cannot charge less than one rupee.
  if (subtotal - discount < 100) discount = subtotal;
  return { subtotal, discount, total: subtotal - discount, code: c.code };
}

/** Spreads the order discount over its lines, to the paisa. */
export function spread(prices, total) {
  const sum = prices.reduce((a, b) => a + b, 0);
  if (!sum) return prices.map(() => 0);
  let used = 0, running = 0;
  return prices.map((p) => {
    running += p;
    const share = Math.round((running * total) / sum) - used;
    used += share;
    return share;
  });
}

/* ---------- Creating ---------- */

export function createOrder({ products, customer, userId = null, couponCode, method, gift = false }) {
  if (!products.length) throw new UserError('Your cart is empty.');
  const email = parseEmail(customer.email);
  const name = oneLine(customer.name, 100);
  if (name.length < 2) throw new UserError('Enter your name.');
  const gstin = oneLine(customer.gstin, 20).toUpperCase();
  if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(gstin)) throw new UserError('That GSTIN does not look right. It should have 15 characters, or leave it empty.');

  const id = db.tx(() => {
    const subtotal = products.reduce((s, p) => s + p.price, 0);
    const price = gift ? { subtotal, discount: subtotal, total: 0, code: null } : priceWithCoupon(subtotal, couponCode, email);
    const orderId = db.insert('orders', {
      number: orderNumber(), token: token(24), user_id: userId, email, name,
      phone: oneLine(customer.phone, 20), company: oneLine(customer.company, 120), gstin, state: oneLine(customer.state, 60),
      subtotal: price.subtotal, discount: price.discount, coupon_code: price.code, total: price.total,
      payment_method: price.total === 0 && method !== 'manual' ? 'free' : method, created_at: now(),
    });
    const paid = spread(products.map((p) => p.price), price.total);
    products.forEach((p, i) => {
      const itemId = db.insert('order_items', { order_id: orderId, product_id: p.id, title: p.title, price: p.price, paid_amount: paid[i], download_token: token(24) });
      for (const productId of new Set([p.id, ...contents(p)])) db.insert('order_item_products', { order_item_id: itemId, product_id: productId });
    });
    addEvent(orderId, 'Order created');
    return orderId;
  });
  return orderById(id);
}

/* ---------- Tax and invoice numbers ---------- */

/** Prices include GST, so tax is worked out backwards from the total. */
export function taxSplit(total, rate, sameState) {
  if (!rate || !total) return { taxable: total, cgst: 0, sgst: 0, igst: 0 };
  let taxable = Math.round(total / (1 + rate / 100));
  if (!sameState) return { taxable, cgst: 0, sgst: 0, igst: total - taxable };
  if ((total - taxable) % 2) taxable -= 1; // CGST and SGST must be equal
  const half = (total - taxable) / 2;
  return { taxable, cgst: half, sgst: half, igst: 0 };
}

export function financialYear(iso) {
  const [y, m] = day(iso).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

function nextInvoiceNumber(iso) {
  const fy = financialYear(iso);
  const { value } = db.get(
    `INSERT INTO settings (key, value) VALUES (?, '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) RETURNING value`, `_invoice_${fy}`);
  return `${settings().invoice_prefix || 'INV'}/${fy}/${String(value).padStart(4, '0')}`;
}

/* ---------- Status changes ---------- */

/**
 * The only way an order becomes paid. The browser callback, the webhook and the admin can all
 * call it for the same order; the first one wins and the rest do nothing.
 */
export function markPaid(orderId, { method, paymentId, reference, note }) {
  const at = now();
  const s = settings();
  const changed = db.tx(() => {
    const order = orderById(orderId);
    if (!order || order.status === 'paid' || order.status === 'refunded') return false;
    const gst = s.gst_enabled === '1';
    const rate = gst ? Number(s.gst_rate) || 0 : 0;
    const split = taxSplit(order.total, rate, Boolean(order.state) && order.state === s.seller_state);
    db.update('orders', orderId, {
      status: 'paid', paid_at: at, payment_method: method || order.payment_method,
      gateway_payment_id: paymentId || order.gateway_payment_id, payment_reference: reference || order.payment_reference,
      invoice_number: order.total > 0 ? nextInvoiceNumber(at) : null, tax_rate: rate, ...split,
      seller: JSON.stringify({
        name: s.legal_name || s.store_name, address: s.address, gstin: gst ? s.gstin : '', state: s.seller_state,
        sac: gst ? s.sac_code : '', email: s.support_email, phone: s.support_phone,
      }),
    });
    const daysValid = Number(s.download_days) || 0;
    db.run('UPDATE order_items SET download_limit = ?, download_expires_at = ? WHERE order_id = ?',
      Number(s.download_limit) || 0, daysValid ? new Date(Date.now() + daysValid * 86400_000).toISOString() : null, orderId);
    addEvent(orderId, note || 'Payment confirmed');
    return true;
  });
  if (changed) {
    const order = orderById(orderId);
    const data = { order, items: orderItems(orderId) };
    sendMail(order.email, `Your downloads: order ${order.number}`, 'order-paid', data);
    notifyOwner(`New order ${order.number}: ${money(order.total)}`, 'owner-order', data);
  }
  return changed;
}

export function markRefunded(orderId, note) {
  return db.tx(() => {
    const order = orderById(orderId);
    if (!order || order.status !== 'paid') return false;
    db.update('orders', orderId, { status: 'refunded', refunded_at: now() });
    addEvent(orderId, note);
    return true;
  });
}

export function cancelOrder(orderId) {
  const order = orderById(orderId);
  if (!order || !['pending', 'review'].includes(order.status)) throw new UserError('Only unpaid orders can be cancelled.');
  db.update('orders', orderId, { status: 'cancelled' });
  addEvent(orderId, 'Cancelled by admin');
}

export function submitUpiReference(order, input) {
  const reference = oneLine(input, 40);
  if (!/^[A-Za-z0-9-]{6,40}$/.test(reference)) throw new UserError('Enter the UPI transaction ID (UTR) from your payment app. It is usually 12 digits.');
  if (!['pending', 'review'].includes(order.status)) return;
  db.update('orders', order.id, { status: 'review', payment_method: 'upi', payment_reference: reference });
  addEvent(order.id, `Customer sent UPI reference ${reference}`);
  notifyOwner(`Check UPI payment for ${order.number}: ${money(order.total)}`, 'owner-upi', { order: orderById(order.id) });
}

/* ---------- Razorpay ---------- */

/** Asks Razorpay what happened to an order and brings ours in line. Safe to call at any time. */
export async function reconcile(order) {
  if (!order.gateway_order_id || !['pending', 'cancelled'].includes(order.status) || !rp.razorpayReady()) return order;
  const payments = await rp.gatewayPayments(order.gateway_order_id);
  let paid = payments.find((p) => p.status === 'captured');
  if (!paid) {
    const held = payments.find((p) => p.status === 'authorized');
    if (held) paid = await rp.capturePayment(held.id, held.amount);
  }
  if (paid) acceptGatewayPayment(order, paid);
  return orderById(order.id);
}

export function acceptGatewayPayment(order, payment) {
  if (payment.status !== 'captured' || payment.order_id !== order.gateway_order_id) return false;
  if (payment.amount !== order.total || payment.currency !== 'INR') {
    addEvent(order.id, `Payment ${payment.id} does not match the order total. Check it in Razorpay.`);
    return false;
  }
  return markPaid(order.id, { method: 'razorpay', paymentId: payment.id, note: `Paid with Razorpay (${payment.method || 'online'}), ${payment.id}` });
}

export async function refundOrder(orderId) {
  const order = orderById(orderId);
  if (order?.status !== 'paid') throw new UserError('Only paid orders can be refunded.');
  if (order.payment_method === 'razorpay' && order.gateway_payment_id) {
    const refund = await rp.refundPayment(order.gateway_payment_id, order.total);
    markRefunded(orderId, `Refund of ${money(order.total)} sent through Razorpay, ${refund.id}. Downloads turned off.`);
  } else {
    markRefunded(orderId, 'Marked as refunded by admin. Downloads turned off.');
  }
}

/* ---------- Downloads ---------- */

const WHOLE = 0; // stands for "everything in one ZIP" where a file is counted
const SAME_DOWNLOAD = 6 * 3600_000;

/**
 * Whether the same visitor was given the same file in the last few hours. Trying again, carrying on after a dropped
 * connection and a download manager that opens several connections are all one download. The request does not always
 * show which it is: a CDN in front of the store asks for the whole file every time.
 */
const again = (itemId, fileId, ip) => Boolean(db.get(
  'SELECT 1 FROM downloads WHERE order_item_id = ? AND file_id = ? AND ip = ? AND created_at > ?', itemId, fileId, ip, new Date(Date.now() - SAME_DOWNLOAD).toISOString()));

/** Checks that a private link may still be used and returns the order line behind it. */
function openLine(itemToken, fileId, ip) {
  const item = db.get(
    `SELECT oi.*, o.status, o.number FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.download_token = ?`, String(itemToken));
  if (!item) throw new UserError('This download link is not valid.', 404);
  if (item.status !== 'paid') throw new UserError('Downloads are not available for this order.', 403);
  if (item.download_expires_at && item.download_expires_at < now()) throw new UserError('This download link has expired. Contact us and we will renew it.', 403);
  const used = db.get('SELECT n FROM download_counts WHERE order_item_id = ? AND file_id = ?', item.id, fileId)?.n || 0;
  if (item.download_limit && used >= item.download_limit && !again(item.id, fileId, ip)) throw new UserError('This download has reached its limit. Contact us and we will reset it.', 403);
  return item;
}

export function findDownload(itemToken, fileId, ip = '') {
  const id = Number(fileId) || -1;
  const item = openLine(itemToken, id, ip);
  const file = db.get(
    'SELECT f.* FROM product_files f JOIN order_item_products x ON x.product_id = f.product_id WHERE f.id = ? AND x.order_item_id = ?', id, item.id);
  if (!file) throw new UserError('That file is no longer available.', 404);
  return { item, file };
}

/** Everything one order line unlocks, for the ZIP. */
export function findBundle(itemToken, ip = '') {
  const { id, order_id: orderId } = openLine(itemToken, WHOLE, ip);
  const item = orderItems(orderId).find((i) => i.id === id);
  if (!item.files.length) throw new UserError('Those files are no longer available.', 404);
  return item;
}

/** Without a file, this counts the ZIP with everything. */
export function recordDownload(item, file, ip = '') {
  const id = file?.id ?? WHOLE;
  db.tx(() => {
    if (again(item.id, id, ip)) return;
    db.run('UPDATE order_items SET download_count = download_count + 1 WHERE id = ?', item.id);
    db.run('INSERT INTO download_counts (order_item_id, file_id, n) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1', item.id, id);
    db.insert('downloads', { order_item_id: item.id, file_id: id, file_name: file?.original_name ?? `${item.title} (everything, ZIP)`, ip, created_at: now() });
  });
}

export function resetDownloads(orderId) {
  const daysValid = Number(settings().download_days) || 0;
  db.tx(() => {
    db.run('DELETE FROM download_counts WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)', orderId);
    db.run('UPDATE order_items SET download_expires_at = ? WHERE order_id = ?', daysValid ? new Date(Date.now() + daysValid * 86400_000).toISOString() : null, orderId);
    addEvent(orderId, 'Download limit reset');
  });
}

export const paymentMethods = () => {
  const s = settings();
  return [
    rp.razorpayReady() && { id: 'razorpay', label: 'UPI, card, net banking or wallet', hint: 'Instant download. Secure payment by Razorpay.' },
    s.upi_enabled === '1' && s.upi_id && { id: 'upi', label: 'Direct UPI transfer', hint: 'Scan a QR code and send the transaction ID. We check it by hand, then release your files.' },
    config.testPayments && { id: 'test', label: 'Test payment', hint: 'No money moves. For trying the store out only.' },
  ].filter(Boolean);
};
