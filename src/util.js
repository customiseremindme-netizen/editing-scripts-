import crypto from 'node:crypto';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { config } from './config.js';

export const now = () => new Date().toISOString();
export const token = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

/** Money is stored as integer paise everywhere. */
export function money(paise) {
  const whole = paise % 100 === 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR',
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
  }).format(paise / 100);
}
export const moneyExact = (paise) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

export function parseRupees(input, { optional = false } = {}) {
  const s = String(input ?? '').replace(/[₹,\s]/g, '');
  if (s === '') return optional ? null : 0;
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) throw new UserError(`"${input}" is not a valid amount. Use a number like 499 or 499.50.`);
  return Math.round(parseFloat(s) * 100);
}

export const slugify = (s) =>
  String(s).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

export const lines = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
export const clean = (s, max = 200) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
export const oneLine = (s, max = 200) => clean(s, max * 2).replace(/\s+/g, ' ').slice(0, max);

export function email(input) {
  const e = oneLine(input, 254).toLowerCase();
  if (!/^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:.]{2,}$/.test(e)) throw new UserError('Enter a valid email address.');
  return e;
}

/** Only http(s) or site-relative links are allowed, so a stored link can never run script. */
export function url(input, label = 'Link') {
  const u = oneLine(input, 500);
  if (!u) return '';
  if (/^\/(?!\/)/.test(u)) return u;
  try {
    if (/^https?:$/.test(new URL(u).protocol)) return u;
  } catch { /* fall through */ }
  throw new UserError(`${label} must start with https://`);
}

export const markdown = (src) =>
  sanitizeHtml(marked.parse(String(src || '')), {
    allowedTags: ['h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'a', 'code', 'pre', 'blockquote', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img'],
    allowedAttributes: { a: ['href'], img: ['src', 'alt', 'loading'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    transformTags: { h1: 'h2' },
  });

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const fmtDate = new Intl.DateTimeFormat('en-IN', { timeZone: config.timezone, day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = new Intl.DateTimeFormat('en-IN', { timeZone: config.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
export const date = (iso) => (iso ? fmtDate.format(new Date(iso)) : '');
export const dateTime = (iso) => (iso ? fmtDateTime.format(new Date(iso)) : '');
/** YYYY-MM-DD in the store's own time zone. */
export const day = (iso = new Date()) => fmtDay.format(new Date(iso));

export function shiftDay(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function csv(rows) {
  // A leading = + - @ would be run as a formula when the export is opened in Excel.
  const cell = (v) => {
    let s = String(v ?? '');
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Address of a product page: /pack/design-pack or /tool/colour-swap. */
export const pageOf = (p) => `/${p.kind}/${p.slug}`;
/** Colour class of a tool, from its category. Six colours, then they repeat. */
export const tone = (p) => `c${p.tone ? ((p.tone - 1) % 6) + 1 : 0}`;
/** Small sideways offsets, so a pile of boxes looks stacked by hand. */
export const nudge = (i) => [0, 9, -6, 5, -9, 4, -4, 7, -3][i % 9];
/** How many boxes a picture of a pack shows at most. */
export const PILE = 10;
/** Some of the tools with every kind among them, in their usual order, for places that cannot show them all. */
export function pickSome(tools, n = PILE) {
  if (tools.length <= n) return tools;
  const kinds = [...Map.groupBy(tools, (t) => t.category_slug).values()], chosen = new Set();
  for (let i = 0; chosen.size < n; i++) for (const kind of kinds) if (kind[i] && chosen.size < n) chosen.add(kind[i]);
  return tools.filter((t) => chosen.has(t));
}
/** A pack's name inside a sentence: "the Design Pack", but just "Everything". */
export const named = (title) => (/(pack|kit|bundle|box|set|suite|collection|library)$/i.test(title) && !/^the /i.test(title) ? `the ${title}` : title);
/** Words for a buy button, never too long for it. */
export const getIt = ({ title }) => (title.length > 26 ? 'Get this pack' : `Get ${named(title)}`);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Turns a YouTube or Vimeo link into its privacy-friendly embed address. */
export function videoEmbed(link) {
  let m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(link || '');
  if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  m = /vimeo\.com\/(?:video\/)?(\d+)/.exec(link || '');
  return m ? `https://player.vimeo.com/video/${m[1]}` : '';
}
