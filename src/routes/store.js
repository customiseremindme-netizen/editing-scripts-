import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db } from '../db.js';
import { config, ROOT } from '../config.js';
import { settings } from '../settings.js';
import { now, token, clean, oneLine, UserError, email as parseEmail, videoEmbed, lines } from '../util.js';
import * as catalog from '../services/catalog.js';
import { notifyOwner } from '../mailer.js';
import { rateLimit } from '../security.js';

const r = Router();
const formLimit = rateLimit({ windowMs: 15 * 60_000, max: 8 });

r.get('/', (req, res) => {
  const all = catalog.listProducts({ sort: 'popular' });
  const featured = all.filter((p) => p.featured);
  res.page('store/home', {
    title: null,
    featured: (featured.length ? featured : all).slice(0, 6),
    newest: catalog.listProducts({ sort: 'newest', limit: 8 }),
    total: all.length,
    categories: catalog.categories(),
    reviews: db.all(`SELECT r.*, p.title AS product_title, p.slug FROM reviews r JOIN products p ON p.id = r.product_id
      WHERE r.status = 'approved' AND r.rating >= 4 AND r.body != '' AND p.status = 'published' ORDER BY r.created_at DESC LIMIT 6`),
    faqs: db.all('SELECT * FROM faqs ORDER BY sort, id'),
  });
});

function shop(req, res, category) {
  const q = oneLine(req.query.q, 80);
  const sort = catalog.SORT_LABELS[req.query.sort] ? req.query.sort : 'popular';
  const price = ['free', 'under-500', '500-1500', 'over-1500'].includes(req.query.price) ? req.query.price : '';
  res.page('store/shop', {
    title: category ? category.name : q ? `Search: ${q}` : 'All products',
    description: category?.description,
    noindex: Boolean(q || price || req.query.sort),
    category, q, sort, price, sorts: catalog.SORT_LABELS,
    categories: catalog.categories(),
    products: catalog.listProducts({ category: category?.slug, q, sort, price }),
  });
}
r.get('/shop', (req, res) => shop(req, res, null));
r.get('/category/:slug', (req, res, next) => {
  const category = db.get('SELECT * FROM categories WHERE slug = ? AND active = 1', req.params.slug);
  return category ? shop(req, res, category) : next();
});

/** Also used by the admin to preview drafts. */
export function showProduct(req, res, p, { preview = false } = {}) {
  const images = catalog.imagesOf(p.id);
  const owned = req.user && db.get(
    "SELECT o.token FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = ? AND o.user_id = ? AND o.status = 'paid' LIMIT 1", p.id, req.user.id);
  const abs = (f) => `${config.baseUrl}/media/${f}.webp`;
  const ld = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.title, description: p.seo_description || p.subtitle,
    image: images.map((i) => abs(i.filename)), sku: `P${p.id}`, brand: { '@type': 'Brand', name: settings().store_name },
    offers: { '@type': 'Offer', price: (p.price / 100).toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', url: `${config.baseUrl}/product/${p.slug}` },
  };
  if (p.review_count) ld.aggregateRating = { '@type': 'AggregateRating', ratingValue: p.rating, reviewCount: p.review_count };
  res.page('store/product', {
    title: p.seo_title || p.title, description: p.seo_description || p.subtitle, ogImage: images[0] && abs(images[0].filename),
    noindex: preview, preview, p, images, reviews: catalog.reviewsOf(p.id), owned, ld,
    files: catalog.filesOf(p.id), included: lines(p.included), requirements: lines(p.requirements), changes: lines(p.changelog),
    video: videoEmbed(p.video_url), related: catalog.relatedTo(p), inCart: req.cart.includes(p.id),
  });
}
r.get('/product/:slug', (req, res, next) => {
  const p = catalog.productBySlug(req.params.slug);
  return p?.status === 'published' ? showProduct(req, res, p) : next();
});

r.get('/info/:slug', (req, res, next) => {
  const page = db.get('SELECT * FROM pages WHERE slug = ?', req.params.slug);
  return page ? res.page('store/info', { title: page.title, page }) : next();
});

r.get('/contact', (req, res) => res.page('store/contact', { title: 'Contact', subject: oneLine(req.query.about, 120) }));
r.post('/contact', formLimit, (req, res) => {
  if (req.body.website) return res.redirect(303, '/contact'); // hidden field that only bots fill in
  const m = { name: oneLine(req.body.name, 100), email: parseEmail(req.body.email), subject: oneLine(req.body.subject, 150), body: clean(req.body.message, 4000) };
  if (!m.name || m.body.length < 5) throw new UserError('Add your name and a message.');
  db.insert('messages', { ...m, created_at: now() });
  notifyOwner(`Message from ${m.name}`, 'owner-message', { message: m, replyTo: m.email });
  res.flash('ok', 'Thanks, we have your message and will reply by email.');
  res.redirect(303, '/contact');
});

r.post('/subscribe', formLimit, (req, res) => {
  if (!req.body.website) {
    db.run('INSERT INTO subscribers (email, token, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING', parseEmail(req.body.email), token(18), now());
  }
  res.flash('ok', 'You are on the list. We only write when something new is out.');
  res.redirect(303, '/');
});
r.get('/unsubscribe/:token', (req, res) => {
  db.run('DELETE FROM subscribers WHERE token = ?', req.params.token);
  res.flash('ok', 'You have been removed from the list.');
  res.redirect('/');
});

// Live demos are self-contained pages with their own inline script, so they get their own policy.
r.get('/demo/invoice-creator', (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'");
  res.set('X-Robots-Tag', 'noindex');
  // Same file buyers get, with a flag that prints a DEMO mark across the page.
  const html = fs.readFileSync(path.join(ROOT, 'samples/invoice-creator/InvoiceCreator.html'), 'utf8');
  res.type('html').send(html.replace('<html lang="en">', '<html lang="en" data-demo>'));
});

r.get('/robots.txt', (req, res) => res.type('text').send(
  `User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /order/\nDisallow: /pay/\nDisallow: /account\nDisallow: /download/\n\nSitemap: ${config.baseUrl}/sitemap.xml\n`));
r.get('/sitemap.xml', (req, res) => {
  const urls = [
    ['/'], ['/shop'], ['/contact'],
    ...catalog.categories().filter((c) => c.count).map((c) => [`/category/${c.slug}`]),
    ...db.all("SELECT slug, updated_at FROM products WHERE status = 'published'").map((p) => [`/product/${p.slug}`, p.updated_at]),
    ...db.all('SELECT slug, updated_at FROM pages').map((p) => [`/info/${p.slug}`, p.updated_at]),
  ];
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map(([u, mod]) => `<url><loc>${config.baseUrl}${u}</loc>${mod ? `<lastmod>${mod.slice(0, 10)}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>`);
});

export default r;
