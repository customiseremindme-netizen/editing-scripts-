import helmet from 'helmet';
import { config } from './config.js';
import { UserError } from './util.js';

export const headers = helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'https://*.razorpay.com'],
      frameSrc: ["'self'", 'https://*.razorpay.com', 'https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
      formAction: ["'self'", 'https://*.razorpay.com'],
      frameAncestors: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: config.https ? [] : null,
    },
  },
  strictTransportSecurity: config.https && { maxAge: 31536000, includeSubDomains: false },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // Razorpay opens bank pages in a popup
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
});

/**
 * Cross-site request protection without per-form tokens. Browsers always send Sec-Fetch-Site,
 * or at least Origin, on a cross-site POST. A request with neither is not from a browser and
 * carries no one's cookies.
 */
export function blockCrossSite(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const site = req.get('sec-fetch-site');
  if (site) {
    if (site === 'same-origin' || site === 'none') return next();
  } else {
    const origin = req.get('origin');
    if (!origin) return next();
    try {
      if (origin === config.baseUrl || new URL(origin).host === req.get('host')) return next();
    } catch { /* fall through */ }
  }
  next(new UserError('This request came from another site and was blocked.', 403));
}

/** Small in-memory limiter. One process serves this store, so shared storage is not needed. */
export function rateLimit({ windowMs, max, key = (req) => req.ip, message = 'Too many attempts. Please wait a few minutes and try again.' }) {
  const hits = new Map();
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of hits) if (v.reset < t) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const k = key(req);
    const t = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < t) hits.set(k, (h = { n: 0, reset: t + windowMs }));
    if (++h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.reset - t) / 1000)));
      return next(new UserError(message, 429));
    }
    next();
  };
}
