import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { db, stop, base, Browser, makeProduct, makePack, checkout, buyer, items, fileOf, row, saveItem, adminBrowser, nextDay } from './helpers.js';
// Loaded after the helpers, which point the app at a temporary data folder first.
const { paths } = await import('../src/config.js');
const { saveSettings } = await import('../src/settings.js');
const { issueEmailToken, safeNext } = await import('../src/auth.js');
const { taxSplit, spread, financialYear, priceWithCoupon } = await import('../src/services/orders.js');
const { dayStart } = await import('../src/services/reports.js');
const { parseRupees, csv, markdown, url, day, videoEmbed } = await import('../src/util.js');

after(stop);
const free = () => makeProduct({ price: 0 });

test('money, tax and date helpers', () => {
  assert.equal(parseRupees('1,499.50'), 149950);
  assert.equal(parseRupees('₹ 499'), 49900);
  assert.throws(() => parseRupees('-5'));
  assert.throws(() => parseRupees('12abc'));
  for (const total of [1, 99, 39900, 49901, 99999, 123457]) {
    for (const same of [true, false]) {
      const t = taxSplit(total, 18, same);
      assert.equal(t.taxable + t.cgst + t.sgst + t.igst, total);
      assert.equal(t.cgst, t.sgst);
    }
  }
  assert.deepEqual(spread([100, 100, 100], 100).reduce((a, b) => a + b), 100);
  assert.equal(financialYear('2027-03-31T18:00:00Z'), '26-27');
  assert.equal(financialYear('2027-03-31T18:31:00Z'), '27-28', 'the year turns at midnight in India');
  assert.equal(dayStart('2026-12-23'), '2026-12-22T18:30:00.000Z');
  assert.equal(day('2026-12-22T18:30:00Z'), '2026-12-23');
});

test('text from people is made safe', () => {
  const html = markdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))\n\n<a href="javascript:alert(1)" onclick="go()">y</a>\n\n[fine](https://example.com)');
  assert.doesNotMatch(html, /<script|onerror|onclick|javascript:/);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.throws(() => url('javascript:alert(1)'));
  assert.throws(() => url('//evil.example'));
  assert.match(csv([['=HYPERLINK("http://evil")', 5, -5]]), /"'=HYPERLINK.*,5,-5/);
  assert.equal(safeNext('//evil.example', '/ok'), '/ok');
  assert.equal(safeNext('/\\evil.example', '/ok'), '/ok');
  assert.equal(safeNext('/checkout?a=1', '/ok'), '/checkout?a=1');
  assert.equal(videoEmbed('https://youtu.be/dQw4w9WgXcQ'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(videoEmbed('https://evil.example/'), '');
});

test('coupons follow their rules', () => {
  const add = (row) => db.insert('coupons', { type: 'percent', value: 10, created_at: day(), ...row });
  add({ code: 'TEN' });
  add({ code: 'OLD', ends_on: '2020-01-01' });
  add({ code: 'BIG', type: 'fixed', value: 20000, min_total: 100000 });
  add({ code: 'ALL', value: 100 });
  assert.deepEqual(priceWithCoupon(49900, 'ten').discount, 5000);
  assert.throws(() => priceWithCoupon(49900, 'OLD'), /expired/);
  assert.throws(() => priceWithCoupon(49900, 'NOPE'), /not valid/);
  assert.throws(() => priceWithCoupon(99900, 'BIG'), /₹1,000/);
  assert.equal(priceWithCoupon(100000, 'BIG').total, 80000);
  assert.equal(priceWithCoupon(49950, 'ALL').total, 0);
});

test('a single-use coupon works once per customer', async () => {
  db.insert('coupons', { code: 'ONCE', type: 'percent', value: 100, once_per_customer: 1, created_at: day() });
  const p = makeProduct({ price: 10000 });
  const go = async () => {
    const browser = new Browser();
    await browser.post('/cart/add', { product: p.id });
    await browser.post('/coupon', { code: 'once', to: '/checkout' });
    return browser.post('/checkout', { ...buyer, email: 'once@example.com', expected: 0 });
  };
  assert.match((await go()).to, /^\/order\//);
  const second = await go();
  assert.equal(second.status, 400);
  assert.match(second.text, /already used this coupon/);
});

test('downloads stop at the limit and belong to one product', async () => {
  saveSettings({ download_limit: '2' });
  const p = free(), other = makeProduct();
  const { browser, order } = await checkout([p]);
  const link = `/download/${items(order)[0].download_token}`;
  const get = async (product = p) => (await browser.get(`${link}/${fileOf(product).id}`)).status;
  assert.equal(await get(other), 404, 'cannot reach another product through this link');
  for (const expected of [200, 200, 403]) { assert.equal(await get(), expected); nextDay(); }
  await (await adminBrowser()).post(`/admin/orders/${order.id}/reset`);
  assert.equal(await get(), 200);
  assert.equal((await browser.get('/download/nope/1')).status, 404);
});

test('a download that is picked up again or uses several connections counts once', async () => {
  saveSettings({ download_limit: '2' });
  const p = free();
  const { browser, order } = await checkout([p]);
  const get = async (headers) => (await browser.get(`/download/${items(order)[0].download_token}/${fileOf(p).id}`, headers)).status;
  const count = () => items(order)[0].download_count;
  assert.deepEqual(await Promise.all([get(), get({ range: 'bytes=5-' }), get()]), [200, 206, 200]);
  assert.equal(count(), 1);
  assert.equal(await get({ 'x-forwarded-for': '198.51.100.7' }), 200);
  assert.equal(count(), 2, 'someone else with the link is counted');
  assert.equal(await get({ 'x-forwarded-for': '198.51.100.8' }), 403, 'and the limit holds for the next one');
  assert.equal(await get({ range: 'bytes=5-' }), 206, 'whoever had started can still finish');
  saveSettings({ download_limit: '10' });
});

test('drafts and product files have no public address', async () => {
  const draft = makeProduct({ status: 'draft' });
  const b = new Browser();
  assert.equal((await b.get(`/tool/${draft.slug}`)).status, 404);
  assert.equal((await b.get(`/buy/${draft.slug}`)).status, 404);
  await b.post('/cart/add', { product: draft.id });
  assert.equal(b.jar.has('cart'), false);
  const stored = fileOf(draft).stored_name;
  for (const u of [`/media/${stored}`, `/media/../files/${stored}`, `/media/%2e%2e/files/${stored}`, '/media/..%2fstore.db', '/assets/../.env']) {
    assert.ok([400, 403, 404].includes((await b.get(u)).status), u);
  }
  assert.equal((await (await adminBrowser()).get(`/admin/preview/${draft.id}`)).status, 200);
});

test('every admin page needs an admin', async () => {
  const urls = ['/admin', '/admin/orders', '/admin/orders.csv', '/admin/packs', '/admin/tools', '/admin/preview/1', '/admin/customers.csv', '/admin/settings', '/admin/subscribers.csv', '/admin/files/1/download'];
  const customer = new Browser();
  await customer.post('/register', { name: 'Curious', email: 'curious@example.com', password: 'longenough1' });
  // A customer session placed in the admin cookie must not work either.
  customer.jar.set('asid', customer.jar.get('sid'));
  for (const b of [new Browser(), customer]) {
    for (const u of urls) assert.match((await b.get(u)).to || '', /^\/admin\/login/, u);
    assert.equal((await b.post('/admin/samples/remove')).to, '/admin/login');
  }
  const login = await customer.post('/admin/login', { email: 'curious@example.com', password: 'longenough1' });
  assert.equal(login.status, 401);
});

test('posts from other websites are blocked', async () => {
  const admin = await adminBrowser();
  const cookie = [...admin.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const send = (headers) => fetch(`${base}/admin/coupons/new`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: 'code=EVIL&type=percent&value=99' });
  assert.equal((await send({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await send({ origin: 'https://evil.example' })).status, 403);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM coupons WHERE code = 'EVIL'").n, 0);
});

test('signing up with someone else\'s email does not show their orders', async () => {
  const { order } = await checkout([free()], { email: 'victim@example.com' });
  const b = new Browser();
  await b.post('/register', { name: 'Not Them', email: 'victim@example.com', password: 'longenough1' });
  assert.doesNotMatch((await b.get('/account')).text, new RegExp(order.number));
  // Proving the address, through the emailed link, is what joins them up.
  const user = db.get("SELECT * FROM users WHERE email = 'victim@example.com'");
  await b.get(`/verify/${issueEmailToken(user.id, 'verify')}`);
  assert.match((await b.get('/account')).text, new RegExp(order.number));
});

test('a password reset works once and signs out other devices', async () => {
  const b = new Browser();
  await b.post('/register', { name: 'Reset Me', email: 'reset@example.com', password: 'old-password' });
  assert.equal((await b.get('/account')).status, 200);
  const user = db.get("SELECT * FROM users WHERE email = 'reset@example.com'");
  const token = issueEmailToken(user.id, 'reset');
  await new Browser().post(`/reset/${token}`, { password: 'new-password' });
  assert.match((await b.get('/account')).to, /^\/login/);
  assert.equal((await new Browser().post(`/reset/${token}`, { password: 'again-again' })).status, 410);
  assert.equal((await new Browser().post('/login', { email: 'reset@example.com', password: 'old-password' })).status, 401);
  assert.equal((await new Browser().post('/login', { email: 'reset@example.com', password: 'new-password' })).to, '/account');
});

test('repeated wrong passwords are slowed down', async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await new Browser().post('/login', { email: 'target@example.com', password: 'guess' });
  assert.equal(last.status, 429);
});

test('only buyers can review, and reviews wait for approval', async () => {
  const p = free();
  const { browser, order } = await checkout([p]);
  const post = (body) => browser.post(`/order/${order.token}/review`, { item: items(order)[0].id, rating: 5, body });
  await post('Saved me an hour <b>today</b>');
  const page = () => new Browser().get(`/tool/${p.slug}`);
  assert.doesNotMatch((await page()).text, /Saved me an hour/);
  const review = db.get('SELECT * FROM reviews WHERE product_id = ?', p.id);
  await (await adminBrowser()).post(`/admin/reviews/${review.id}`, { status: 'approved' });
  const shown = (await page()).text;
  assert.match(shown, /Saved me an hour &lt;b&gt;today/);
  assert.match(shown, /"reviewCount":1/);
  await post('Edited later');
  assert.equal(db.get('SELECT status FROM reviews WHERE id = ?', review.id).status, 'pending', 'an edited review is checked again');
  assert.equal((await new Browser().post('/order/nope/review', { item: 1, rating: 5 })).status, 404);
});

test('admin can add a tool with files and pictures, and cannot publish an empty one', async () => {
  const admin = await adminBrowser();
  const save = (to, fields, files) => saveItem(`tools/${to}`, fields, { files });
  const base1 = { title: 'Swatch Namer', sell_alone: '1', price: '499.50', compare_price: '799', status: 'published' };

  const empty = await save('new', base1);
  assert.equal(row(empty.id).status, 'draft');

  const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#0b5a66' } }).png().toBuffer();
  const full = await save(empty.id, base1, { files: ['// script', 'नमस्ते Swatch.jsx'], images: [png, 'cover.png'] });
  const p = row(full.id);
  assert.deepEqual([p.status, p.price, p.compare_price], ['published', 49950, 79900]);
  assert.equal(fileOf(p).original_name, 'नमस्ते Swatch.jsx');
  const img = db.get('SELECT filename FROM product_images WHERE product_id = ?', p.id);
  assert.ok(fs.existsSync(path.join(paths.images, `${img.filename}-s.webp`)));
  assert.equal((await new Browser().get(`/tool/${p.slug}`)).status, 200);

  await admin.post(`/admin/files/${fileOf(p).id}/delete`);
  assert.ok(fileOf(p), 'the last file of a tool on sale cannot be removed');

  await save(p.id, base1, { images: ['<svg onload=alert(1)>', 'x.png'] });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM product_images WHERE product_id = ?', p.id).n, 1, 'a fake image is refused');

  const bad = await save('new', { title: 'Wrong prices', sell_alone: '1', price: '500', compare_price: '400' });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /value="Wrong prices"/, 'what was typed is kept');
  assert.deepEqual(fs.readdirSync(paths.tmp), [], 'no temporary uploads left behind');
});

test('deleting a sold tool keeps the buyer\'s downloads', async () => {
  const p = free();
  const { browser, order } = await checkout([p]);
  await (await adminBrowser()).post(`/admin/delete/${p.id}`);
  assert.equal(row(p.id).status, 'archived');
  assert.equal((await browser.get(`/tool/${p.slug}`)).status, 404);
  assert.equal((await browser.get(`/download/${items(order)[0].download_token}/${fileOf(p).id}`)).status, 200);
});

test('an admin can add an order as a gift', async () => {
  const p = makeProduct({ price: 99900 });
  const res = await (await adminBrowser()).post('/admin/orders/new', { products: p.id, name: 'Gift Person', email: 'gift@example.com', gift: '1' });
  const order = db.get('SELECT * FROM orders WHERE id = ?', /(\d+)$/.exec(res.to)[1]);
  assert.deepEqual([order.status, order.total, order.discount], ['paid', 0, 99900]);
});

test('every page renders, including with odd input', async () => {
  const b = new Browser();
  const p = makeProduct({ price: 49900 });
  const pack = makePack([p, makeProduct({ sell_alone: 0, price: 0 })]);
  const one = makePack([p], { price: 0 });
  const { order } = await checkout([free()]);
  for (const u of ['/', '/packs', '/tools', '/tools/illustrator', '/tools?q=%25_%27', '/tools?q[]=x', `/tool/${p.slug}`, `/pack/${pack.slug}`, `/pack/${one.slug}`, `/buy/${pack.slug}`, `/buy/${one.slug}`, '/cart', '/contact', '/info/terms', '/info/privacy', '/info/refunds', '/info/licence', '/info/delivery', '/login', '/register', '/forgot', '/find-order', '/demo/invoice-creator', '/sitemap.xml', '/robots.txt', '/healthz', `/order/${order.token}`]) {
    assert.equal((await b.get(u)).status, 200, u);
  }
  assert.equal((await b.get(`/buy?pack=${pack.slug}`)).to, `/buy/${pack.slug}`);
  assert.equal((await b.get(`/tool/${pack.slug}`)).to, `/pack/${pack.slug}`, 'a pack opened as a tool goes to the right page');
  for (const u of ['/buy', '/buy/nothing', '/pack/nothing', '/tools/nothing']) assert.equal((await b.get(u.replace(/^\/buy$/, '/buy/none'))).status, 404, u);
  b.jar.set('cart', 'abc.-1.99999999999999999999.7e9');
  assert.equal((await b.get('/cart')).status, 200);
  assert.equal(b.jar.has('cart'), false, 'a broken cart is cleared');
  assert.equal((await b.get('/checkout')).to, '/cart');
  const admin = await adminBrowser();
  for (const u of ['', '?days=7', '?days=90', '/orders', '/orders?q=%25&status=paid&from=2026-01-01&to=2026-12-31', '/orders.csv', '/orders/new', `/orders/${order.id}`, '/packs', '/packs?status=draft&q=x', '/packs/new', `/packs/${pack.id}`, '/tools', '/tools?q=%25', '/tools/new', `/tools/${p.id}`, `/preview/${pack.id}`, `/preview/${p.id}`, '/categories', '/customers', '/customers?q=buyer', '/customers.csv', '/customers/view?email=buyer@example.com', '/coupons', '/reviews', '/messages', '/subscribers.csv', '/content', '/content/pages/1', '/content/pages/new', '/settings']) {
    assert.equal((await admin.get(`/admin${u}`)).status, 200, `/admin${u}`);
  }
  assert.equal((await admin.get(`/admin/tools/${pack.id}`)).to, `/admin/packs/${pack.id}`, 'a pack opens in the pack editor');
  for (const u of ['/admin/orders/999999', '/admin/tools/abc', '/nothing']) assert.equal((await admin.get(u)).status, 404, u);
});

test('settings are checked before they are saved', async () => {
  const admin = await adminBrowser();
  await admin.post('/admin/settings/tax', { gst_enabled: '1', gstin: 'nope', gst_rate: '18', seller_state: 'Kerala', invoice_prefix: 'INV' }, { referer: `${base}/admin/settings` });
  assert.match(admin.flash().text, /GSTIN/);
  await admin.post('/admin/settings/payments', { upi_enabled: '1', upi_id: 'bad' }, { referer: `${base}/admin/settings` });
  assert.match(admin.flash().text, /UPI ID/);
  await admin.post('/admin/settings/store', { store_name: 'My <Shop>', announcement: '', _invoice_hack: '9' });
  assert.match((await new Browser().get('/')).text, /My &lt;Shop&gt;/);
  assert.equal(db.get("SELECT 1 FROM settings WHERE key = '_invoice_hack'"), undefined);
});
