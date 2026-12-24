import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { db, stop, base, Browser, saveItem, adminBrowser, makeProduct, makePack, buy, fileOf, row, unzip } from './helpers.js';
// Loaded after the helpers, which point the app at a temporary data folder first.
const { config, paths, ROOT } = await import('../src/config.js');
const { settings } = await import('../src/settings.js');

after(stop);
const run = promisify(execFile);
const newId = () => crypto.randomBytes(16).toString('hex');
const waiting = (id) => path.join(paths.tmp, `up-${id}`);

/** What the editor does before it saves: sends one piece of a file to its place. */
async function piece(id, at, data, browser) {
  const res = await (browser || await adminBrowser()).request(`/admin/uploads/${id}?at=${at}`, { method: 'POST', body: data, headers: { 'sec-fetch-site': 'same-origin', 'x-save': '1' } });
  return { status: res.status, to: res.to, json: res.text.startsWith('{') ? JSON.parse(res.text) : null };
}
const tool = (more = {}) => ({ title: 'Big Tool', price: '499', sell_alone: '1', status: 'published', ...more });
const named = (id, size, name = 'big.zip') => JSON.stringify({ files: [{ id, name, size }], images: [] });

test('a big file can arrive in pieces, and a piece that was cut off can be sent again', async () => {
  const whole = crypto.randomBytes(300_000), id = newId();
  assert.deepEqual((await piece(id, 0, whole.subarray(0, 100_000))).json, { ok: true });
  assert.equal((await piece(id, 100_000, whole.subarray(100_000, 140_000))).status, 200, 'stopped part of the way through');
  assert.equal((await piece(id, 100_000, whole.subarray(100_000, 200_000))).status, 200, 'the same piece again, complete this time');
  assert.equal((await piece(id, 200_000, whole.subarray(200_000))).status, 200);

  const res = await saveItem('tools/new', tool({ sent: named(id, whole.length) }), { quiet: true });
  assert.match(res.says, /live/);
  const file = fileOf(row(res.id));
  assert.equal(file.original_name, 'big.zip');
  assert.equal(file.size, whole.length);
  assert.ok(fs.readFileSync(path.join(paths.files, file.stored_name)).equals(whole), 'every byte is in its place');
  assert.ok(!fs.existsSync(waiting(id)));
});

test('a mistake in the form does not mean sending the files again', async () => {
  const data = Buffer.from('a finished upload'), id = newId();
  await piece(id, 0, data);
  const wrong = await saveItem('tools/new', tool({ title: '', sent: named(id, data.length) }), { quiet: true });
  assert.deepEqual([wrong.status, wrong.json.field], [400, 'title']);
  assert.ok(fs.existsSync(waiting(id)), 'the file waits for the next try');
  const res = await saveItem('tools/new', tool({ title: 'Named Now', sent: named(id, data.length) }), { quiet: true });
  assert.equal(fileOf(row(res.id)).size, data.length);
});

test('an upload that is incomplete, too large or not from an admin is refused', async () => {
  const id = newId(), limit = config.maxUploadMb;
  assert.equal((await piece(id, 5000, 'x')).status, 409, 'nothing arrived before this piece');
  await piece(id, 0, 'only half');
  const short = await saveItem('tools/new', tool({ sent: named(id, 18) }), { quiet: true });
  assert.deepEqual([short.status, short.json.again], [400, true], 'the editor is told to send it again');
  for (const bad of ['../../store.db', 'short', newId().toUpperCase()]) assert.equal((await piece(encodeURIComponent(bad), 0, 'x')).status, 400, bad);
  assert.equal((await saveItem('tools/new', tool({ sent: '{' }), { quiet: true })).status, 400);
  config.maxUploadMb = 0.001;
  try {
    assert.equal((await piece(newId(), 0, Buffer.alloc(3000))).status, 413);
  } finally { config.maxUploadMb = limit; }
  const stranger = newId();
  assert.equal((await piece(stranger, 0, 'x', new Browser())).to, '/admin/login');
  assert.ok(!fs.existsSync(waiting(stranger)));
});

test('uploads nobody saved are cleared out after a day', async () => {
  const old = newId(), fresh = newId();
  await piece(old, 0, 'forgotten');
  fs.utimesSync(waiting(old), new Date(Date.now() - 2 * 86400_000), new Date(Date.now() - 2 * 86400_000));
  await piece(fresh, 0, 'new');
  assert.deepEqual([fs.existsSync(waiting(old)), fs.existsSync(waiting(fresh))], [false, true]);
});

test('the setup link lets the owner choose a sign-in once, and a new key helps an owner who is locked out', async () => {
  const link = (key) => `/admin/setup/${key}`;
  const key = crypto.randomBytes(24).toString('hex');
  const b = new Browser();
  assert.equal((await b.get(link(key))).to, '/admin/login', 'no key is set');
  config.setupKey = 'too-short';
  assert.equal((await b.get(link('too-short'))).to, '/admin/login', 'a key that could be guessed does not count');
  config.setupKey = key;
  assert.equal((await b.get(link(`${key}x`))).to, '/admin/login');
  assert.match((await b.get(link(key))).text, /Choose your sign-in/);

  const weak = await b.post(link(key), { email: 'me@studio.example', password: 'short' });
  assert.equal(weak.status, 400);
  assert.match(weak.text, /at least 8 characters/);
  assert.match(weak.text, /value="me@studio\.example"/);
  assert.equal((await b.post(link(key), { email: 'me@studio.example', password: 'first-password' })).to, '/admin');
  assert.equal((await b.get('/admin')).status, 200, 'signed in at once');

  const other = new Browser();
  assert.equal((await other.post(link(key), { email: 'thief@example.com', password: 'long-enough' })).to, '/admin/login', 'the link is used up');
  assert.equal(db.get("SELECT 1 FROM users WHERE email = 'thief@example.com'"), undefined);

  config.setupKey = crypto.randomBytes(24).toString('hex');
  assert.equal((await other.post(link(config.setupKey), { email: 'me@studio.example', password: 'second-password' })).to, '/admin');
  assert.match((await b.get('/admin')).to, /^\/admin\/login/, 'the old session is signed out');
  config.setupKey = '';
});

test('a temporary address stays out of search engines', async () => {
  assert.equal((await fetch(base)).headers.get('x-robots-tag'), null);
  config.temporary = true;
  try {
    for (const u of ['/', '/packs', '/sitemap.xml', '/healthz']) assert.equal((await fetch(base + u)).headers.get('x-robots-tag'), 'noindex', u);
    assert.match((await (await adminBrowser()).get('/admin')).text, /Connect your own domain/);
  } finally { config.temporary = false; }
});

test('a visitor on plain http is sent to the secure address', async () => {
  const get = async (proto) => { const res = await fetch(`${base}/packs?a=1`, { redirect: 'manual', headers: proto && { 'x-forwarded-proto': proto } }); return [res.status, res.headers.get('location')]; };
  const { baseUrl } = config;
  assert.deepEqual(await get('http'), [200, null], 'nothing changes on a store without https');
  Object.assign(config, { https: true, baseUrl: 'https://store.example' });
  try {
    assert.deepEqual(await get('http'), [301, 'https://store.example/packs?a=1']);
    assert.deepEqual(await get('https'), [200, null]);
    assert.deepEqual(await get(), [200, null], 'and it can never go round in circles');
  } finally { Object.assign(config, { https: false, baseUrl }); }
});

test('a setting saved by another copy of the app shows up at once', () => {
  const before = settings().store_name;
  const elsewhere = new DatabaseSync(paths.db);
  elsewhere.prepare("INSERT INTO settings (key, value) VALUES ('store_name', 'Changed Elsewhere') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  assert.equal(settings().store_name, 'Changed Elsewhere');
  elsewhere.prepare("UPDATE settings SET value = ? WHERE key = 'store_name'").run(before);
  elsewhere.close();
  assert.equal(settings().store_name, before);
});

test('several copies can start together in an empty folder, and the samples come only once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-first-'));
  const code = "const { bootstrap } = await import('./src/bootstrap.js'); await bootstrap(); const { db } = await import('./src/db.js'); console.log(JSON.stringify(db.get('SELECT (SELECT COUNT(*) FROM categories) AS categories, (SELECT COUNT(*) FROM products) AS products'))); db.close();";
  const start = async () => {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dir, SAMPLES: 'true', ADMIN_EMAIL: '', ADMIN_PASSWORD: '' } });
    return JSON.parse(stdout.trim().split('\n').at(-1));
  };
  const together = await Promise.all([start(), start(), start()]);
  assert.equal(new Set(together.map((r) => r.categories)).size, 1);
  const first = await start();
  assert.equal(first.products, 12);
  const store = new DatabaseSync(path.join(dir, 'store.db'));
  store.exec('PRAGMA foreign_keys = ON; DELETE FROM products');
  store.close();
  assert.equal((await start()).products, 0, 'samples that were removed do not come back');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a backup holds the whole store and a new store can start from it', async () => {
  const tool = makeProduct({ title: 'Kept Safe' });
  await buy([makePack([tool])]);
  assert.match((await new Browser().get('/admin/backup')).to, /^\/admin\/login/);
  const { jar } = await adminBrowser();
  const res = await fetch(`${base}/admin/backup`, { headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const zip = Buffer.from(await res.arrayBuffer());
  assert.match(res.headers.get('content-disposition'), /filename="[^"]+ backup \d{4}-\d\d-\d\d\.zip"/);
  assert.equal(Number(res.headers.get('content-length')), zip.length);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-restored-'));
  for (const [name, data] of unzip(zip)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), data);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'files', fileOf(tool).stored_name), 'utf8'), `contents of ${fileOf(tool).stored_name}`);
  const count = 'SELECT (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM users) AS users';
  const code = `const { bootstrap } = await import('./src/bootstrap.js'); await bootstrap(); const { db } = await import('./src/db.js'); console.log(JSON.stringify([db.get('${count}'), db.get('PRAGMA integrity_check').integrity_check])); db.close();`;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: { ...process.env, DATA_DIR: dir, ADMIN_EMAIL: '', ADMIN_PASSWORD: '' } });
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)), [{ ...db.get(count) }, 'ok']);
  assert.ok(!fs.readdirSync(paths.tmp).some((f) => f.startsWith('backup-')), 'the copy of the database is gone again');
  fs.rmSync(dir, { recursive: true, force: true });
});
