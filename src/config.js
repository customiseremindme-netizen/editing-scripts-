import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.NODE_ENV !== 'test' && fs.existsSync(path.join(ROOT, '.env'))) {
  process.loadEnvFile(path.join(ROOT, '.env'));
}

const env = process.env;
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

const production = env.NODE_ENV === 'production';
const port = int(env.PORT, 3000);
const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

export const config = {
  production,
  port,
  baseUrl,
  https: baseUrl.startsWith('https://'),
  // Number of reverse proxies in front of the app. Needed for correct client IPs in rate limiting.
  trustProxy: int(env.TRUST_PROXY, production ? 1 : 0),
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
  dataDirIsDefault: !env.DATA_DIR,
  timezone: env.STORE_TIMEZONE || 'Asia/Kolkata',
  maxUploadMb: int(env.MAX_UPLOAD_MB, 500),
  admin: { email: env.ADMIN_EMAIL || '', password: env.ADMIN_PASSWORD || '' },
  // Opens /admin/setup/<key>, where the owner chooses their own sign-in. Each key works once.
  setupKey: env.SETUP_KEY || '',
  // Fills a new, empty store with the sample packs on its first start.
  samples: bool(env.SAMPLES, false),
  // The free address a host hands out. Search engines are asked to skip it, so it never competes with the real one.
  temporary: /\.hostingersite\.com$/i.test(baseUrl),
  razorpay: {
    keyId: env.RAZORPAY_KEY_ID || '',
    keySecret: env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
    apiBase: env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1',
  },
  // Lets you complete orders without money changing hands. Always off in production.
  testPayments: !production && bool(env.TEST_PAYMENTS, false),
  smtp: {
    host: env.SMTP_HOST || '',
    port: int(env.SMTP_PORT, 465),
    secure: bool(env.SMTP_SECURE, int(env.SMTP_PORT, 465) === 465),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || env.SMTP_USER || '',
  },
};

export const paths = {
  db: path.join(config.dataDir, 'store.db'),
  files: path.join(config.dataDir, 'files'),
  images: path.join(config.dataDir, 'images'),
  tmp: path.join(config.dataDir, 'tmp'),
  outbox: path.join(config.dataDir, 'outbox'),
};

export function ensureDirs() {
  for (const dir of [config.dataDir, paths.files, paths.images, paths.tmp, paths.outbox]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
