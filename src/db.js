import { DatabaseSync } from 'node:sqlite';
import { paths, ensureDirs } from './config.js';

export const migrations = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
    blocked INTEGER NOT NULL DEFAULT 0,
    email_verified_at TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('customer','admin')),
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('reset','verify')),
    expires_at TEXT NOT NULL
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    included TEXT NOT NULL DEFAULT '',
    requirements TEXT NOT NULL DEFAULT '',
    works_with TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '1.0',
    changelog TEXT NOT NULL DEFAULT '',
    price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
    compare_price INTEGER,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
    featured INTEGER NOT NULL DEFAULT 0,
    demo_url TEXT NOT NULL DEFAULT '',
    video_url TEXT NOT NULL DEFAULT '',
    seo_title TEXT NOT NULL DEFAULT '',
    seo_description TEXT NOT NULL DEFAULT '',
    sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX products_status ON products(status, category_id);

  CREATE TABLE product_images (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    alt TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX product_images_product ON product_images(product_id, sort);

  CREATE TABLE product_files (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX product_files_product ON product_files(product_id);

  CREATE TABLE coupons (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    type TEXT NOT NULL CHECK (type IN ('percent','fixed')),
    value INTEGER NOT NULL CHECK (value > 0),
    min_total INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER,
    once_per_customer INTEGER NOT NULL DEFAULT 0,
    starts_on TEXT,
    ends_on TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    gstin TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    subtotal INTEGER NOT NULL,
    discount INTEGER NOT NULL DEFAULT 0,
    coupon_code TEXT COLLATE NOCASE,
    total INTEGER NOT NULL,
    tax_rate REAL NOT NULL DEFAULT 0,
    taxable INTEGER NOT NULL DEFAULT 0,
    cgst INTEGER NOT NULL DEFAULT 0,
    sgst INTEGER NOT NULL DEFAULT 0,
    igst INTEGER NOT NULL DEFAULT 0,
    seller TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','review','paid','refunded','cancelled')),
    payment_method TEXT NOT NULL,
    gateway_order_id TEXT UNIQUE,
    gateway_payment_id TEXT,
    payment_reference TEXT NOT NULL DEFAULT '',
    invoice_number TEXT UNIQUE,
    created_at TEXT NOT NULL,
    paid_at TEXT,
    refunded_at TEXT
  );
  CREATE INDEX orders_status ON orders(status, paid_at);
  CREATE INDEX orders_email ON orders(email);
  CREATE INDEX orders_user ON orders(user_id);

  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    price INTEGER NOT NULL,
    paid_amount INTEGER NOT NULL,
    download_token TEXT NOT NULL UNIQUE,
    download_count INTEGER NOT NULL DEFAULT 0,
    download_limit INTEGER NOT NULL DEFAULT 0,
    download_expires_at TEXT
  );
  CREATE INDEX order_items_order ON order_items(order_id);
  CREATE INDEX order_items_product ON order_items(product_id);

  CREATE TABLE order_events (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX order_events_order ON order_events(order_id);

  CREATE TABLE downloads (
    id INTEGER PRIMARY KEY,
    order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX downloads_item ON downloads(order_item_id);

  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    order_item_id INTEGER NOT NULL UNIQUE REFERENCES order_items(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body TEXT NOT NULL DEFAULT '',
    reply TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','hidden')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX reviews_product ON reviews(product_id, status);

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE subscribers (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE pages (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE faqs (
    id INTEGER PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE email_log (
    id INTEGER PRIMARY KEY,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  `,

  // 2: packs. A pack is a product that delivers several tools for one price.
  `
  ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'tool' CHECK (kind IN ('tool','pack'));
  ALTER TABLE products ADD COLUMN sell_alone INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE products ADD COLUMN share_new INTEGER NOT NULL DEFAULT 1;
  UPDATE products SET sell_alone = 1;

  CREATE TABLE pack_items (
    pack_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    PRIMARY KEY (pack_id, product_id)
  ) WITHOUT ROWID;
  CREATE INDEX pack_items_product ON pack_items(product_id);

  -- Every product whose files a line of an order unlocks: the pack itself and each tool in it.
  -- Rows are only ever added, so changing a pack never takes a tool away from someone who paid.
  CREATE TABLE order_item_products (
    order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    PRIMARY KEY (order_item_id, product_id)
  ) WITHOUT ROWID;
  CREATE INDEX order_item_products_product ON order_item_products(product_id);
  INSERT INTO order_item_products SELECT id, product_id FROM order_items WHERE product_id IS NOT NULL;

  -- The download limit is per file, so a pack with many tools does not use it up. File 0 is the ZIP with everything.
  CREATE TABLE download_counts (
    order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (order_item_id, file_id)
  ) WITHOUT ROWID;
  `,
  // Which file a download was, so that picking up a broken one is not counted again.
  'ALTER TABLE downloads ADD COLUMN file_id INTEGER;',
];

ensureDirs();
const conn = new DatabaseSync(paths.db);
conn.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

const cache = new Map();
const prepare = (sql) => {
  let st = cache.get(sql);
  if (!st) cache.set(sql, (st = conn.prepare(sql)));
  return st;
};

let depth = 0;
export const db = {
  get: (sql, ...params) => prepare(sql).get(...params),
  all: (sql, ...params) => prepare(sql).all(...params),
  run: (sql, ...params) => prepare(sql).run(...params),
  exec: (sql) => conn.exec(sql),
  /** Runs a synchronous function atomically. Nested calls join the outer transaction. */
  tx(fn) {
    if (depth) return fn();
    conn.exec('BEGIN IMMEDIATE');
    depth++;
    try {
      const out = fn();
      conn.exec('COMMIT');
      return out;
    } catch (err) {
      conn.exec('ROLLBACK');
      throw err;
    } finally {
      depth--;
    }
  },
  insert(table, row) {
    const keys = Object.keys(row);
    const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
    return Number(prepare(sql).run(...keys.map((k) => row[k])).lastInsertRowid);
  },
  update(table, id, row) {
    const keys = Object.keys(row);
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    return prepare(sql).run(...keys.map((k) => row[k]), id).changes;
  },
  close: () => conn.close(),
};

/** The version is read inside the lock, because during a deploy two copies of the app can start at once. */
export function migrate() {
  const step = () => {
    const { user_version: v } = conn.prepare('PRAGMA user_version').get();
    if (v >= migrations.length) return false;
    conn.exec(migrations[v]);
    conn.exec(`PRAGMA user_version = ${v + 1}`);
    return true;
  };
  while (db.tx(step));
}
