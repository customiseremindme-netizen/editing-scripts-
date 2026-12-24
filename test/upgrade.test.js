import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* Starts from a store saved before packs existed and brings it up to date, the way a new version does on its first run. */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-upgrade-'));
Object.assign(process.env, { NODE_ENV: 'test', DATA_DIR: dataDir });
const { db, migrate, migrations } = await import('../src/db.js');
after(() => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('a store from before packs keeps its products, orders and downloads', async () => {
  const at = new Date().toISOString();
  db.exec(migrations[0]);
  db.exec('PRAGMA user_version = 1');
  const product = db.insert('products', { slug: 'old-tool', title: 'Old Tool', price: 49900, status: 'published', created_at: at, updated_at: at });
  const file = db.insert('product_files', { product_id: product, original_name: 'old.jsx', stored_name: 'old', size: 3, created_at: at });
  const order = db.insert('orders', { number: 'ORD-OLD', token: 'old-token', email: 'old@example.com', name: 'Old Buyer', subtotal: 49900, total: 49900, status: 'paid', payment_method: 'razorpay', created_at: at, paid_at: at });
  db.insert('order_items', { order_id: order, product_id: product, title: 'Old Tool', price: 49900, paid_amount: 49900, download_token: 'old-link', download_limit: 5 });

  migrate();
  migrate(); // a second start changes nothing
  const { purchasable } = await import('../src/services/catalog.js');
  const { findDownload, recordDownload, orderItems } = await import('../src/services/orders.js');
  assert.equal(db.get('PRAGMA user_version').user_version, migrations.length);
  assert.deepEqual(purchasable([product]).map((p) => [p.kind, p.price]), [['tool', 49900]], 'still sold on its own');
  assert.equal(findDownload('old-link', file).file.original_name, 'old.jsx', 'the old link still works');
  const { item, file: found } = findDownload('old-link', file);
  recordDownload(item, found, '198.51.100.1');
  assert.deepEqual(orderItems(order)[0].files.map((f) => [f.id, f.downloaded]), [[file, 1]]);
});
