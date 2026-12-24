import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db } from '../db.js';
import { config, ROOT } from '../config.js';
import { settings } from '../settings.js';
import { now, token, clean, oneLine, UserError, email as parseEmail, videoEmbed, lines, pageOf, pickSome } from '../util.js';
import * as catalog from '../services/catalog.js';
import { notifyOwner } from '../mailer.js';
import { rateLimit } from '../security.js';

const r = Router();
const formLimit = rateLimit({ windowMs: 15 * 60_000, max: 8 });

const HOME_TOOLS = 12;

r.get('/', (req, res) => {
  const packs = catalog.packs();
  const tools = catalog.listTools();
  res.page('store/home', {
    title: null, wide: true, packs, main: catalog.mainPack(packs), tools: pickSome(tools, HOME_TOOLS), total: tools.length, inPacks: catalog.packsByTool(),
    demo: tools.find((t) => t.demo_url), free: tools.find((t) => t.sell_alone && t.price === 0),
    reviews: db.all(`SELECT r.*, p.title AS product_title, p.slug, p.kind FROM reviews r JOIN products p ON p.id = r.product_id
      WHERE r.status = 'approved' AND r.rating >= 4 AND r.body != '' AND p.status = 'published' ORDER BY r.created_at DESC LIMIT 6`),
    faqs: db.all('SELECT * FROM faqs ORDER BY sort, id'),
  });
});

r.get('/packs', (req, res) => {
  const packs = catalog.packs();
  res.page('store/packs', { title: 'Packs', description: 'Every pack, what is inside it and what it costs.', packs, main: catalog.mainPack(packs) });
});

function tools(req, res, category) {
  const q = oneLine(req.query.q, 80);
  res.page('store/tools', {
    title: category ? category.name : q ? `Search: ${q}` : 'Tools',
    description: category?.description || 'Every tool we make and the packs it comes in.',
    noindex: Boolean(q), category, q, categories: catalog.categories(),
    tools: catalog.listTools({ category: category?.slug, q }), inPacks: catalog.packsByTool(),
  });
}
r.get('/tools', (req, res) => tools(req, res, null));
r.get('/tools/:slug', (req, res, next) => {
  const category = db.get('SELECT * FROM categories WHERE slug = ? AND active = 1', req.params.slug);
  return category ? tools(req, res, category) : next();
});

/** Page of a pack or a tool. Also used by the admin to preview drafts. */
export function showProduct(req, res, p, { preview = false } = {}) {
  const pack = p.kind === 'pack';
  if (pack) catalog.withTools(p, { all: preview });
  const images = catalog.imagesOf(p.id);
  const onSale = pack || p.sell_alone;
  const abs = (f) => `${config.baseUrl}/media/${f}.webp`;
  const ld = onSale ? {
    '@context': 'https://schema.org', '@type': 'Product', name: p.title, description: p.seo_description || p.subtitle,
    image: images.map((i) => abs(i.filename)), sku: `P${p.id}`, brand: { '@type': 'Brand', name: settings().store_name },
    offers: { '@type': 'Offer', price: (p.price / 100).toFixed(2), priceCurrency: 'INR', availability: 'https://schema.org/InStock', url: config.baseUrl + pageOf(p) },
  } : null;
  if (ld && p.review_count) ld.aggregateRating = { '@type': 'AggregateRating', ratingValue: p.rating, reviewCount: p.review_count };
  const packs = catalog.packs();
  res.page(pack ? 'store/pack' : 'store/tool', {
    title: p.seo_title || p.title, description: p.seo_description || p.subtitle, ogImage: images[0] && abs(images[0].filename), canonical: config.baseUrl + pageOf(p),
    noindex: preview, preview, p, images, onSale, ld, reviews: catalog.reviewsOf(p.id), owned: req.user && catalog.ownedBy(req.user.id, p),
    files: [p, ...(p.tools || [])].flatMap((x) => catalog.filesOf(x.id)),
    included: lines(p.included), requirements: lines(p.requirements), changes: lines(p.changelog), video: videoEmbed(p.video_url),
    inCart: req.cart.includes(p.id), inPacks: catalog.packsByTool(),
    others: packs.filter((x) => x.id !== p.id), bigger: pack ? catalog.biggerPack([p], p.price) : null,
    packs: pack ? [] : packs.filter((x) => x.tools.some((t) => t.id === p.id)),
  });
}
for (const kind of ['pack', 'tool']) {
  r.get(`/${kind}/:slug`, (req, res, next) => {
    const p = catalog.productBySlug(req.params.slug);
    if (p?.status !== 'published') return next();
    return p.kind === kind ? showProduct(req, res, p) : res.redirect(301, pageOf(p));
  });
}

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

// Browsers that support it fetch a page as soon as the pointer rests on its link, so it opens at once.
const PRIVATE = ['/admin*', '/admin/*', '/cart', '/checkout', '/buy/*', '/buy*', '/pay/*', '/order/*', '/download/*', '/verify/*', '/unsubscribe/*', '/demo/*', '/assets/*', '/media/*'];
r.get('/speculation-rules.json', (req, res) => res.set('Cache-Control', 'public, max-age=86400').type('application/speculationrules+json').send(JSON.stringify({
  prefetch: [{ source: 'document', where: { and: [{ href_matches: '/*' }, { not: { href_matches: PRIVATE } }] }, eagerness: 'moderate' }],
})));

r.get('/robots.txt', (req, res) => res.type('text').send(
  `User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /buy/\nDisallow: /order/\nDisallow: /pay/\nDisallow: /account\nDisallow: /download/\n\nSitemap: ${config.baseUrl}/sitemap.xml\n`));
r.get('/sitemap.xml', (req, res) => {
  const urls = [
    ['/'], ['/packs'], ['/tools'], ['/contact'],
    ...catalog.categories().filter((c) => c.count).map((c) => [`/tools/${c.slug}`]),
    ...db.all("SELECT kind, slug, updated_at FROM products WHERE status = 'published' ORDER BY kind, id").map((p) => [pageOf(p), p.updated_at]),
    ...db.all('SELECT slug, updated_at FROM pages').map((p) => [`/info/${p.slug}`, p.updated_at]),
  ];
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map(([u, mod]) => `<url><loc>${config.baseUrl}${u}</loc>${mod ? `<lastmod>${mod.slice(0, 10)}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>`);
});

export default r;
