import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import compression from 'compression';
import { config, paths, ROOT } from './config.js';
import { settings } from './settings.js';
import { headline } from './services/catalog.js';
import { db } from './db.js';
import { loadCustomer } from './auth.js';
import { headers, blockCrossSite } from './security.js';
import * as u from './util.js';
import { themeOf, themeCss, markSvg } from './themes.js';
import { STATUS_LABELS, METHOD_LABELS } from './services/orders.js';
import store from './routes/store.js';
import checkout, { webhook } from './routes/checkout.js';
import account from './routes/account.js';
import admin from './routes/admin.js';

/** Static files get a content hash in their address, so browsers can cache them for good. */
const hashes = new Map();
function asset(file) {
  if (!hashes.has(file) || !config.production) {
    const body = fs.readFileSync(path.join(ROOT, 'public', file));
    hashes.set(file, crypto.createHash('sha1').update(body).digest('hex').slice(0, 10));
  }
  return `/assets/${file}?v=${hashes.get(file)}`;
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // The cart and sign-in only work over https, so someone who typed the address without it is sent on.
  app.use((req, res, next) => (config.https && req.get('x-forwarded-proto') === 'http' && ['GET', 'HEAD'].includes(req.method)
    ? res.redirect(301, config.baseUrl + req.originalUrl) : next()));
  app.set('views', path.join(ROOT, 'views'));
  app.set('view engine', 'ejs');
  if (config.production) app.enable('view cache');

  app.use(headers);
  app.use((req, res, next) => {
    if (config.temporary) res.set('X-Robots-Tag', 'noindex');
    next();
  });
  app.use(compression());
  app.get('/healthz', (req, res) => res.json({ ok: true, products: db.get('SELECT COUNT(*) AS n FROM products').n }));

  app.get('/favicon.svg', (req, res) => {
    const t = themeOf(settings().theme);
    res.set('Cache-Control', 'public, max-age=3600').type('image/svg+xml').send(markSvg({ boxes: t.text, strap: t.hot, bg: t.bg }));
  });

  const forever = { maxAge: '365d', immutable: true, index: false };
  app.use('/assets', express.static(path.join(ROOT, 'public'), config.production ? forever : { index: false }));
  app.use('/media', express.static(paths.images, forever));

  // The signature covers the exact bytes sent, so this route needs the raw body.
  app.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), webhook);

  app.use(blockCrossSite);
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(loadCustomer);

  Object.assign(app.locals, {
    ...u, asset, config, STATUS_LABELS, METHOD_LABELS, themeOf, themeCss,
    json: (v) => JSON.stringify(v).replace(/</g, '\\u003c'),
  });

  app.use((req, res, next) => {
    req.body ??= {};
    res.set('Cache-Control', 'private, no-cache');
    req.cart = [...new Set((req.cookies.cart || '').split('.').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 50);

    res.flash = (type, text) => res.cookie('flash', JSON.stringify({ type, text }), { httpOnly: true, sameSite: 'lax', secure: config.https, maxAge: 60_000 });
    let flash = null;
    // A page fetched ahead of a click must not use up the message meant for the next real visit.
    if (req.cookies.flash && req.method === 'GET' && !/prefetch/.test(req.get('sec-purpose') || '')) {
      try { flash = JSON.parse(req.cookies.flash); } catch { /* ignore */ }
      res.clearCookie('flash', { httpOnly: true, sameSite: 'lax', secure: config.https });
    }
    Object.assign(res.locals, { store: settings(), path: req.path, flash, cartCount: req.cart.length, canonical: config.baseUrl + req.path });

    /** Renders a view inside a layout. */
    res.page = (view, data = {}) => {
      const layout = data.layout || (view.startsWith('admin/') ? 'admin/layout' : 'store/layout');
      if (layout === 'store/layout') {
        res.locals.headline ??= headline();
        res.locals.footerPages ??= db.all('SELECT slug, title FROM pages ORDER BY sort, id');
        res.set('Speculation-Rules', '"/speculation-rules.json"');
      }
      app.render(view, { ...res.locals, ...data }, (err, body) => {
        if (err) return next(err);
        app.render(layout, { ...res.locals, ...data, body }, (err2, html) => (err2 ? next(err2) : res.type('html').send(html)));
      });
    };
    next();
  });

  app.use('/admin', admin);
  app.use(store);
  app.use(checkout);
  app.use(account);

  app.use((req, res) => res.status(404).page('store/error', { title: 'Page not found', status: 404, message: 'That page does not exist, or it has moved.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || (err.name === 'MulterError' ? 400 : 500);
    if (status >= 500 && !err.expose) console.error(req.method, req.originalUrl, err);
    const message = err.name === 'MulterError' && err.code === 'LIMIT_FILE_SIZE' ? `That file is too large. The limit is ${config.maxUploadMb} MB.`
      : err.expose || status < 500 ? err.message : 'Something went wrong on our side. Please try again.';
    if (res.headersSent) return res.destroy();
    if (req.get('x-save')) return res.status(status).json({ error: message, again: err.again }); // the admin editor, see saveItem
    // A failed form goes back to where it was sent from, with the reason shown.
    const back = req.get('referer');
    if (req.method === 'POST' && res.flash && back && status !== 429) {
      try {
        const u2 = new URL(back);
        if (u2.host === req.get('host')) {
          res.flash('error', message);
          return res.redirect(303, u2.pathname + u2.search);
        }
      } catch { /* show the error page */ }
    }
    if (!res.page) return res.status(status).type('text').send(message);
    res.status(status).page('store/error', { title: status === 404 ? 'Not found' : 'That did not work', status, message });
  });
  return app;
}
