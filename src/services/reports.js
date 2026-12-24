import { db } from '../db.js';
import { config } from '../config.js';
import { day, shiftDay } from '../util.js';

/** Converts a store-local calendar day to the UTC instant it starts at. */
export function dayStart(ymd) {
  const guess = new Date(`${ymd}T00:00:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: config.timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(guess).map((p) => [p.type, Number(p.value)]));
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString();
}

const totals = (from, to) => ({
  ...db.get(`SELECT COALESCE(SUM(total),0) AS revenue, COUNT(*) AS orders, COALESCE(SUM(total > 0),0) AS paid_orders
             FROM orders WHERE status = 'paid' AND paid_at >= ? AND paid_at < ?`, from, to),
  refunds: db.get("SELECT COALESCE(SUM(total),0) AS n FROM orders WHERE status = 'refunded' AND refunded_at >= ? AND refunded_at < ?", from, to).n,
  buyers: db.get("SELECT COUNT(DISTINCT email) AS n FROM orders WHERE status = 'paid' AND paid_at >= ? AND paid_at < ?", from, to).n,
  downloads: db.get('SELECT COUNT(*) AS n FROM downloads WHERE created_at >= ? AND created_at < ?', from, to).n,
});

export function overview(days) {
  const today = day();
  const first = shiftDay(today, 1 - days);
  const from = dayStart(first), to = dayStart(shiftDay(today, 1)), prev = dayStart(shiftDay(first, -days));

  const series = new Map();
  for (let i = 0; i < days; i++) series.set(shiftDay(first, i), { revenue: 0, orders: 0 });
  for (const o of db.all("SELECT paid_at, total FROM orders WHERE status = 'paid' AND paid_at >= ? AND paid_at < ?", from, to)) {
    const d = series.get(day(o.paid_at));
    if (d) { d.revenue += o.total; d.orders += 1; }
  }
  return {
    days,
    now: totals(from, to),
    before: totals(prev, from),
    series: [...series].map(([date, v]) => ({ date, ...v })),
    top: db.all(
      `SELECT oi.product_id AS id, MAX(oi.title) AS title, MAX(p.kind) AS kind, COUNT(*) AS sold, SUM(oi.paid_amount) AS revenue
       FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.id = oi.product_id
       WHERE o.status = 'paid' AND o.paid_at >= ? AND o.paid_at < ?
       GROUP BY oi.product_id ORDER BY revenue DESC, sold DESC LIMIT 6`, from, to),
  };
}

export const todo = () => ({
  review: db.get("SELECT COUNT(*) AS n FROM orders WHERE status = 'review'").n,
  reviews: db.get("SELECT COUNT(*) AS n FROM reviews WHERE status = 'pending'").n,
  messages: db.get("SELECT COUNT(*) AS n FROM messages WHERE status = 'new'").n,
  samples: db.get("SELECT COUNT(*) AS n FROM products WHERE sample = 1 AND status != 'archived'").n,
  packs: db.get("SELECT COUNT(*) AS n FROM products WHERE kind = 'pack' AND status = 'published'").n,
  failedMail: db.get("SELECT COUNT(*) AS n FROM email_log WHERE status = 'failed' AND created_at > ?", new Date(Date.now() - 7 * 86400_000).toISOString()).n,
});
