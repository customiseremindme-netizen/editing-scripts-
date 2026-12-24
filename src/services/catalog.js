import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { db } from '../db.js';
import { paths } from '../config.js';
import { now, token, UserError, slugify } from '../util.js';

/*
 * Everything sold is a row in "products". A tool is one script, workbook or skill with its own files.
 * A pack is a product that delivers several tools for one price. Tools are only sold through packs,
 * unless "sell_alone" is switched on for them.
 */

const CARD = `
  SELECT p.*, c.name AS category_name, c.slug AS category_slug, COALESCE(c.id, 0) AS tone,
    (SELECT filename FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image,
    (SELECT ROUND(AVG(rating), 1) FROM reviews r WHERE r.product_id = p.id AND r.status = 'approved') AS rating,
    (SELECT COUNT(*) FROM reviews r WHERE r.product_id = p.id AND r.status = 'approved') AS review_count
  FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

/** Tools are always listed by category, which also keeps the colours in a stack together. */
const BY_CATEGORY = 'COALESCE(c.sort, 999), p.id';

const marks = (list) => list.map(() => '?').join(',');
const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export const categories = () =>
  db.all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.kind = 'tool' AND p.status = 'published') AS count
          FROM categories c WHERE active = 1 ORDER BY sort, name`);

export const productBySlug = (slug) => db.get(`${CARD} WHERE p.slug = ?`, slug);
export const productById = (id) => db.get(`${CARD} WHERE p.id = ?`, id);
export const imagesOf = (id) => db.all('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort, id', id);
export const filesOf = (id) => db.all('SELECT * FROM product_files WHERE product_id = ? ORDER BY id', id);
export const reviewsOf = (id) => db.all("SELECT * FROM reviews WHERE product_id = ? AND status = 'approved' ORDER BY created_at DESC", id);

/* ---------- Tools ---------- */

export function listTools({ category, q } = {}) {
  const where = ["p.kind = 'tool'", "p.status = 'published'"];
  const args = [];
  if (category) { where.push('c.slug = ?'); args.push(category); }
  for (const word of String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
    where.push(`(p.title || ' ' || p.subtitle || ' ' || p.works_with || ' ' || p.description || ' ' || COALESCE(c.name,'')) LIKE ? ESCAPE '\\'`);
    args.push(like(word));
  }
  return db.all(`${CARD} WHERE ${where.join(' AND ')} ORDER BY ${BY_CATEGORY}`, ...args);
}

/** Published packs of every tool, as a map from tool id. Cheapest first. */
export function packsByTool() {
  const map = new Map();
  for (const x of db.all(`SELECT pi.product_id, p.id, p.title, p.slug, p.kind, p.price FROM pack_items pi JOIN products p ON p.id = pi.pack_id WHERE p.status = 'published' ORDER BY p.price, p.id`)) {
    map.set(x.product_id, [...(map.get(x.product_id) || []), x]);
  }
  return map;
}

/* ---------- Packs ---------- */

/** Tools in a pack. Drafts and archived tools are left out unless asked for. */
export const toolsOf = (packId, { all = false } = {}) =>
  db.all(`${CARD} JOIN pack_items pi ON pi.product_id = p.id WHERE pi.pack_id = ?${all ? '' : " AND p.status = 'published'"} ORDER BY ${BY_CATEGORY}`, packId);

/** Adds the tools, and what they would cost one by one if every one of them can really be bought that way. */
export function withTools(pack, options) {
  pack.tools = toolsOf(pack.id, options);
  const apart = pack.tools.length > 1 && pack.tools.every((t) => t.sell_alone) ? pack.tools.reduce((s, t) => s + t.price, 0) : 0;
  pack.apart = apart > pack.price ? apart : 0;
  return pack;
}

export const packs = () =>
  db.all(`${CARD} WHERE p.kind = 'pack' AND p.status = 'published' ORDER BY p.price, p.id`).map((p) => withTools(p));

/** The pack shown first: the one marked in the admin, or else the most expensive. */
export const mainPack = (list) => list.find((p) => p.featured) || list.at(-1);

/** The pack offered in the header of every page. */
export const headline = () => db.get(`${CARD} WHERE p.kind = 'pack' AND p.status = 'published' ORDER BY p.featured DESC, p.price DESC, p.id DESC LIMIT 1`);

/** Replaces one side of the pack and tool list: what is in a pack, or which packs a tool is in. */
export function setPackItems({ packId, toolId }, ids) {
  const [own, other] = packId ? ['pack_id', 'product_id'] : ['product_id', 'pack_id'];
  db.tx(() => {
    db.run(`DELETE FROM pack_items WHERE ${own} = ?`, packId || toolId);
    for (const id of new Set(ids)) {
      if (db.get('SELECT 1 FROM products WHERE id = ? AND kind = ?', id, packId ? 'tool' : 'pack')) db.insert('pack_items', { [own]: packId || toolId, [other]: id });
    }
  });
}

/**
 * Run after any change to a pack or a tool. Gives earlier buyers the tools added since they paid, for packs
 * that promise that, and takes a pack off sale when nothing is left in it. Returns what it did.
 */
export function syncPacks() {
  return db.tx(() => {
    const missing = `
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id AND o.status IN ('pending','review','paid')
      JOIN products pack ON pack.id = oi.product_id AND pack.kind = 'pack' AND pack.share_new = 1
      JOIN pack_items pi ON pi.pack_id = pack.id
      JOIN products t ON t.id = pi.product_id AND t.status = 'published'
      WHERE NOT EXISTS (SELECT 1 FROM order_item_products x WHERE x.order_item_id = oi.id AND x.product_id = t.id)`;
    const { buyers } = db.get(`SELECT COUNT(DISTINCT o.id) AS buyers ${missing} AND o.status = 'paid'`);
    db.run(`INSERT INTO order_item_products (order_item_id, product_id) SELECT oi.id, t.id ${missing}`);
    const empty = db.all(`
      SELECT id, title FROM products p WHERE kind = 'pack' AND status = 'published'
        AND NOT EXISTS (SELECT 1 FROM product_files f WHERE f.product_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM pack_items pi JOIN products t ON t.id = pi.product_id WHERE pi.pack_id = p.id AND t.status = 'published')`);
    for (const p of empty) db.update('products', p.id, { status: 'draft' });
    return { buyers, unpublished: empty.map((p) => p.title) };
  });
}

/* ---------- Buying ---------- */

/** Published products by id, in the order given. Buyers can only pick packs and tools that are sold alone. */
export function purchasable(ids, { any = false } = {}) {
  if (!ids.length) return [];
  const rows = db.all(`${CARD} WHERE p.status = 'published' ${any ? '' : "AND (p.kind = 'pack' OR p.sell_alone = 1)"} AND p.id IN (${marks(ids)})`, ...ids);
  return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean).map((p) => (p.kind === 'pack' ? withTools(p) : p));
}

/** The ids of the tools a buyer gets from a product. */
export const contents = (p) => (p.kind === 'pack' && p.tools.length ? p.tools.map((t) => t.id) : [p.id]);
const covers = (big, small) => contents(small).every((id) => contents(big).includes(id));

/**
 * Adds a product to a cart without letting anyone pay twice for the same tool.
 * Returns the new list of ids and a sentence to show when something was left out.
 */
export function addToCart(ids, product) {
  const cart = purchasable(ids).filter((p) => p.id !== product.id);
  const bigger = cart.find((p) => contents(p).length > contents(product).length && covers(p, product));
  if (bigger) return { ids: cart.map((p) => p.id), note: `${product.title} is already part of the ${bigger.title} in your cart.` };
  const inside = cart.filter((p) => covers(product, p));
  return {
    ids: [...cart.filter((p) => !inside.includes(p)).map((p) => p.id), product.id],
    note: inside.length ? `${inside.map((p) => p.title).join(' and ')} ${inside.length > 1 ? 'are' : 'is'} part of the ${product.title}, so we took ${inside.length > 1 ? 'them' : 'it'} out.` : '',
  };
}

/** The cheapest pack that has everything already chosen and more, with the difference in tools and price. */
export function biggerPack(products, subtotal) {
  const have = new Set(products.flatMap(contents));
  if (!have.size) return null;
  const pack = packs().find((p) => !products.some((x) => x.id === p.id) && contents(p).length > have.size && [...have].every((id) => contents(p).includes(id)));
  return pack ? { pack, more: contents(pack).length - have.size, extra: pack.price - subtotal } : null;
}

/** The private link of a paid order that already gives this person everything in the product. */
export function ownedBy(userId, product) {
  const ids = contents(product);
  return db.get(
    `SELECT o.token FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN order_item_products x ON x.order_item_id = oi.id
     WHERE o.user_id = ? AND o.status = 'paid' AND x.product_id IN (${marks(ids)}) GROUP BY oi.id HAVING COUNT(*) = ? ORDER BY o.id DESC LIMIT 1`,
    userId, ...ids, ids.length)?.token;
}

export function uniqueSlug(table, wanted, exceptId = 0) {
  const base = slugify(wanted) || 'item';
  let slug = base;
  for (let n = 2; db.get(`SELECT 1 FROM ${table} WHERE slug = ? AND id != ?`, slug, exceptId); n++) slug = `${base}-${n}`;
  return slug;
}

/* ---------- Pictures and files ---------- */

/** Re-encodes an upload as WebP in two sizes. Anything that is not really an image is rejected here. */
export async function addImage(productId, source, alt = '') {
  const name = token(12);
  try {
    const img = sharp(source, { limitInputPixels: 60_000_000 }).rotate();
    await img.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 84 }).toFile(path.join(paths.images, `${name}.webp`));
    await img.clone().resize({ width: 720, height: 720, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(path.join(paths.images, `${name}-s.webp`));
  } catch {
    throw new UserError('One of the images could not be read. Upload a JPG, PNG or WebP file.');
  }
  const { n } = db.get('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM product_images WHERE product_id = ?', productId);
  return db.insert('product_images', { product_id: productId, filename: name, alt, sort: n });
}

const unlinkQuiet = (f) => fs.unlink(f).catch(() => {});

export async function removeImage(id) {
  const img = db.get('SELECT * FROM product_images WHERE id = ?', id);
  if (!img) return;
  db.run('DELETE FROM product_images WHERE id = ?', id);
  await Promise.all([unlinkQuiet(path.join(paths.images, `${img.filename}.webp`)), unlinkQuiet(path.join(paths.images, `${img.filename}-s.webp`))]);
}

/** Moves an uploaded file into private storage. It is only ever served through a paid download link. */
export async function addFile(productId, tmpPath, originalName, { copy = false } = {}) {
  const stored = token(18);
  const dest = path.join(paths.files, stored);
  if (copy) await fs.copyFile(tmpPath, dest); else await fs.rename(tmpPath, dest);
  const { size } = await fs.stat(dest);
  const safe = path.basename(originalName).replace(/[\u0000-\u001f"\\/]/g, '').slice(0, 180) || 'download';
  return db.insert('product_files', { product_id: productId, original_name: safe, stored_name: stored, size, created_at: now() });
}

/** True when there is something to hand over: a tool needs a file, a pack needs a file or a published tool. */
export const deliverable = (p) =>
  Boolean(db.get('SELECT 1 FROM product_files WHERE product_id = ?', p.id) || (p.kind === 'pack' && toolsOf(p.id).length));

const sold = (id) => Boolean(db.get(
  "SELECT 1 FROM order_item_products x JOIN order_items oi ON oi.id = x.order_item_id JOIN orders o ON o.id = oi.order_id WHERE x.product_id = ? AND o.status = 'paid'", id));

export async function removeFile(id) {
  const file = db.get('SELECT f.*, p.status, p.kind FROM product_files f JOIN products p ON p.id = f.product_id WHERE f.id = ?', id);
  if (!file) return;
  const { n } = db.get('SELECT COUNT(*) AS n FROM product_files WHERE product_id = ?', file.product_id);
  const last = n === 1 && !(file.kind === 'pack' && toolsOf(file.product_id).length);
  if (last && (file.status === 'published' || sold(file.product_id))) {
    throw new UserError('This is the only file buyers can download. Upload the replacement first, then delete this one.');
  }
  db.run('DELETE FROM product_files WHERE id = ?', id);
  await unlinkQuiet(path.join(paths.files, file.stored_name));
}

/** Anything that is part of an order is archived, so past buyers keep their downloads. */
export async function deleteProduct(id) {
  if (db.get('SELECT 1 FROM order_item_products WHERE product_id = ?', id)) {
    db.update('products', id, { status: 'archived', updated_at: now() });
    return 'archived';
  }
  const files = filesOf(id);
  const images = imagesOf(id);
  db.run('DELETE FROM products WHERE id = ?', id);
  await Promise.all([
    ...files.map((f) => unlinkQuiet(path.join(paths.files, f.stored_name))),
    ...images.flatMap((i) => [unlinkQuiet(path.join(paths.images, `${i.filename}.webp`)), unlinkQuiet(path.join(paths.images, `${i.filename}-s.webp`))]),
  ]);
  return 'deleted';
}
