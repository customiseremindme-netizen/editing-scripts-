import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { db } from '../db.js';
import { paths } from '../config.js';
import { now, token, UserError, slugify } from '../util.js';

const CARD = `
  SELECT p.*, c.name AS category_name, c.slug AS category_slug,
    (SELECT filename FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image,
    (SELECT alt FROM product_images i WHERE i.product_id = p.id ORDER BY sort, id LIMIT 1) AS image_alt,
    (SELECT ROUND(AVG(rating), 1) FROM reviews r WHERE r.product_id = p.id AND r.status = 'approved') AS rating,
    (SELECT COUNT(*) FROM reviews r WHERE r.product_id = p.id AND r.status = 'approved') AS review_count,
    (SELECT COUNT(*) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = p.id AND o.status = 'paid') AS sales
  FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

const SORTS = {
  popular: 'sales DESC, p.featured DESC, p.created_at DESC',
  newest: 'p.created_at DESC, p.id DESC',
  'price-low': 'p.price ASC, p.id',
  'price-high': 'p.price DESC, p.id',
};
export const SORT_LABELS = { popular: 'Most popular', newest: 'Newest', 'price-low': 'Price: low to high', 'price-high': 'Price: high to low' };

const like = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export const categories = () =>
  db.all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.status = 'published') AS count
          FROM categories c WHERE active = 1 ORDER BY sort, name`);

export function listProducts({ category, q, sort = 'popular', price, featured, limit = 200 } = {}) {
  const where = ["p.status = 'published'"];
  const args = [];
  if (category) { where.push('c.slug = ?'); args.push(category); }
  if (featured) where.push('p.featured = 1');
  if (price === 'free') where.push('p.price = 0');
  if (price === 'under-500') where.push('p.price > 0 AND p.price < 50000');
  if (price === '500-1500') where.push('p.price BETWEEN 50000 AND 150000');
  if (price === 'over-1500') where.push('p.price > 150000');
  for (const word of String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
    where.push(`(p.title || ' ' || p.subtitle || ' ' || p.works_with || ' ' || p.description || ' ' || COALESCE(c.name,'')) LIKE ? ESCAPE '\\'`);
    args.push(like(word));
  }
  return db.all(`${CARD} WHERE ${where.join(' AND ')} ORDER BY ${SORTS[sort] || SORTS.popular} LIMIT ?`, ...args, limit);
}

export const productBySlug = (slug) => db.get(`${CARD} WHERE p.slug = ?`, slug);
export const productById = (id) => db.get(`${CARD} WHERE p.id = ?`, id);
export const imagesOf = (id) => db.all('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort, id', id);
export const filesOf = (id) => db.all('SELECT * FROM product_files WHERE product_id = ? ORDER BY id', id);
export const reviewsOf = (id) => db.all("SELECT * FROM reviews WHERE product_id = ? AND status = 'approved' ORDER BY created_at DESC", id);
export const relatedTo = (p) =>
  db.all(`${CARD} WHERE p.status = 'published' AND p.id != ? ORDER BY (p.category_id IS ?) DESC, sales DESC, p.featured DESC, p.created_at DESC LIMIT 3`, p.id, p.category_id);

export function cartProducts(ids) {
  if (!ids.length) return [];
  const rows = db.all(`${CARD} WHERE p.status = 'published' AND p.id IN (${ids.map(() => '?').join(',')})`, ...ids);
  return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean);
}

export function uniqueSlug(table, wanted, exceptId = 0) {
  const base = slugify(wanted) || 'item';
  let slug = base;
  for (let n = 2; db.get(`SELECT 1 FROM ${table} WHERE slug = ? AND id != ?`, slug, exceptId); n++) slug = `${base}-${n}`;
  return slug;
}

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

export async function removeFile(id) {
  const file = db.get('SELECT f.*, p.status FROM product_files f JOIN products p ON p.id = f.product_id WHERE f.id = ?', id);
  if (!file) return;
  const { n } = db.get('SELECT COUNT(*) AS n FROM product_files WHERE product_id = ?', file.product_id);
  const { sold } = db.get("SELECT COUNT(*) AS sold FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = ? AND o.status = 'paid'", file.product_id);
  if (n === 1 && (file.status === 'published' || sold)) {
    throw new UserError('This is the only file buyers can download. Upload the replacement first, then delete this one.');
  }
  db.run('DELETE FROM product_files WHERE id = ?', id);
  await unlinkQuiet(path.join(paths.files, file.stored_name));
}

/** Products with orders are archived so past buyers keep their downloads. */
export async function deleteProduct(id) {
  if (db.get('SELECT 1 FROM order_items WHERE product_id = ?', id)) {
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
