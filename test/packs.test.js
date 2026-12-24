import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, stop, base, Browser, makeProduct, makePack, checkout, buy, items, fileOf, row, saveItem, adminBrowser, nextDay } from './helpers.js';
// Loaded after the helpers, which point the app at a temporary data folder first.
const { paths } = await import('../src/config.js');
const { saveSettings } = await import('../src/settings.js');
const { purchasable, biggerPack } = await import('../src/services/catalog.js');
const { findBundle } = await import('../src/services/orders.js');
const { bundle } = await import('../src/services/bundle.js');

after(stop);
const cartOf = (b) => (b.jar.get('cart') || '').split('.').filter(Boolean).map(Number);
const inPack = (pack) => db.all('SELECT product_id AS id FROM pack_items WHERE pack_id = ? ORDER BY 1', pack.id).map((x) => x.id);
/** What the pack editor sends, with changes. */
const packForm = (pack, tools, more = {}) => ({ title: pack.title, price: String(pack.price / 100), status: 'published', share_new: '1', tools: tools.map((t) => t.id), ...more });

/** Names and sizes of the entries in a ZIP, read from its own directory. */
function entries(zip) {
  const out = [];
  for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0; at = zip.indexOf('PK\x01\x02', at + 46, 'latin1')) {
    out.push(zip.subarray(at + 46, at + 46 + zip.readUInt16LE(at + 28)).toString('utf8'));
  }
  return out.sort();
}

test('the store opens before anything is for sale', async () => {
  const b = new Browser();
  for (const u of ['/', '/packs', '/tools', '/tools/excel', '/cart']) assert.equal((await b.get(u)).status, 200, u);
  assert.doesNotMatch((await b.get('/')).text, /href="\/buy\/"/);
});

test('a pack delivers the files of its own tools and nothing else, one by one or as a ZIP', async () => {
  const a = makeProduct({ title: 'Arrow: Maker?', sell_alone: 0 }), b = makeProduct({ files: 2, sell_alone: 0 }), outsider = makeProduct();
  const pack = makePack([a, b], { title: 'Everyday Pack' });
  const guide = db.insert('product_files', { product_id: pack.id, original_name: 'Guide.pdf', stored_name: 'guide', size: 5, created_at: pack.created_at });
  fs.writeFileSync(path.join(paths.files, 'guide'), 'guide');

  const waiting = await checkout([pack]);
  const link = `/download/${items(waiting.order)[0].download_token}`;
  assert.equal((await waiting.browser.get(link)).status, 403, 'no ZIP before payment');
  assert.equal((await waiting.browser.get(`${link}/${fileOf(a).id}`)).status, 403, 'no file before payment');

  const { get, line, order } = await buy([pack]);
  assert.equal(order.total, pack.price);
  assert.equal(await get(fileOf(a)), 200);
  assert.equal(await get(fileOf(b)), 200);
  assert.equal(await get({ id: guide }), 200);
  assert.equal(await get(fileOf(outsider)), 404, 'a tool outside the pack stays closed');

  const res = await fetch(`${base}/download/${line.download_token}`);
  const zip = Buffer.from(await res.arrayBuffer());
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.equal(Number(res.headers.get('content-length')), zip.length, 'the size is known, so browsers can show progress');
  assert.match(res.headers.get('content-disposition'), /filename="Everyday Pack\.zip"/);
  const second = db.all('SELECT original_name AS name FROM product_files WHERE product_id = ? ORDER BY id', b.id).map((f) => f.name);
  assert.deepEqual(entries(zip), [
    `Everyday Pack/Arrow Maker/${fileOf(a).original_name}`, 'Everyday Pack/Guide.pdf', `Everyday Pack/${b.title}/${second[0]}`, `Everyday Pack/${b.title}/${second[1]}`, 'Everyday Pack/Read me first.txt',
  ].sort());
  assert.ok(zip.includes(`contents of ${fileOf(a).stored_name}`));
  assert.ok(!zip.includes(`contents of ${fileOf(outsider).stored_name}`));
});

test('a broken download can carry on, and files are never compressed on the way', async () => {
  const a = makeProduct(), b = makeProduct();
  fs.writeFileSync(path.join(paths.files, fileOf(a).stored_name), 'brush '.repeat(40_000));
  db.run("UPDATE product_files SET original_name = 'brushes.abr' WHERE id = ?", fileOf(a).id);
  const { line } = await buy([makePack([a, b])]);
  const link = `${base}/download/${line.download_token}`;
  const ask = async (url, headers = {}, method = 'GET') => {
    const res = await fetch(url, { method, headers: { 'accept-encoding': 'gzip, br', ...headers } });
    return { status: res.status, head: (name) => res.headers.get(name), body: Buffer.from(await res.arrayBuffer()) };
  };
  const one = await ask(`${link}/${fileOf(a).id}`);
  assert.deepEqual(['content-encoding', 'content-length', 'accept-ranges'].map(one.head), [null, '240000', 'bytes']);

  const { body: zip, head } = await ask(link);
  assert.deepEqual(['content-encoding', 'content-length', 'accept-ranges'].map(head), [null, String(zip.length), 'bytes']);
  const rest = await ask(link, { range: 'bytes=100000-', 'if-range': head('etag') });
  assert.deepEqual([rest.status, rest.head('content-range')], [206, `bytes 100000-${zip.length - 1}/${zip.length}`]);
  assert.ok(rest.body.equals(zip.subarray(100_000)));
  assert.ok((await ask(link, { range: 'bytes=65530-65545' })).body.equals(zip.subarray(65_530, 65_546)));
  assert.ok((await ask(link, { range: 'bytes=-22' })).body.equals(zip.subarray(-22)));
  assert.deepEqual([(await ask(link, { range: `bytes=${zip.length}-` })).status, (await ask(link, {}, 'HEAD')).head('content-length')], [416, String(zip.length)]);

  fs.appendFileSync(path.join(paths.files, fileOf(b).stored_name), ', improved');
  const changed = await ask(link, { range: 'bytes=100000-', 'if-range': head('etag') });
  assert.deepEqual([changed.status, changed.body.length], [200, zip.length + 10], 'half an old ZIP is never joined to half a new one');
});

test('a cancelled ZIP closes the files it was reading', { skip: !fs.existsSync('/proc/self/fd') }, async () => {
  const a = makeProduct(), b = makeProduct();
  for (const p of [a, b]) fs.writeFileSync(path.join(paths.files, fileOf(p).stored_name), Buffer.alloc(4_000_000));
  const { line } = await buy([makePack([a, b])]);
  const open = () => fs.readdirSync('/proc/self/fd').filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(paths.files); } catch { return false; } }).length;
  const { stream } = await bundle(findBundle(line.download_token));
  for (let got = 0; got < 1_000_000;) got += (stream.read() || (await new Promise((r) => { stream.once('readable', r); }), '')).length;
  assert.equal(open(), 1);
  stream.destroy();
  for (let i = 0; open() && i < 100; i++) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(open(), 0);
});

test('a tool that only comes in packs cannot be bought by itself', async () => {
  const tool = makeProduct({ sell_alone: 0, price: 0 });
  makePack([tool]);
  const b = new Browser();
  assert.equal((await b.post('/cart/add', { product: tool.id })).status, 404);
  assert.deepEqual(cartOf(b), []);
  assert.equal((await b.get(`/buy/${tool.slug}`)).to, `/tool/${tool.slug}`, 'the buy link explains instead');
  const before = db.get('SELECT COUNT(*) AS n FROM orders').n;
  await b.post(`/buy/${tool.slug}`, { name: 'Sneaky Person', email: 'sneaky@example.com', expected: 0 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, before, 'and it is not handed out as a free order');
});

test('a tool added later reaches earlier buyers only when the pack promises it', async () => {
  const a = makeProduct(), later = makeProduct({ sell_alone: 0 });
  const kind = makePack([a]), strict = makePack([a], { share_new: 0 });
  const one = await buy([kind]), two = await buy([strict]);
  assert.equal(await one.get(fileOf(later)), 404);

  const saved = await saveItem(`packs/${kind.id}`, packForm(kind, [a, later]));
  assert.match(saved.says, /1 earlier order got the new tools too/);
  await saveItem(`packs/${strict.id}`, packForm(strict, [a, later], { share_new: '' }));
  assert.equal(await one.get(fileOf(later)), 200);
  assert.equal(await two.get(fileOf(later)), 404);
  assert.equal(await (await buy([strict])).get(fileOf(later)), 200, 'new buyers get it either way');
});

test('taking a tool out of a pack or off sale never takes it from someone who paid', async () => {
  const a = makeProduct({ sell_alone: 0 }), b = makeProduct({ sell_alone: 0 });
  const pack = makePack([a, b]);
  const early = await buy([pack]);
  await saveItem(`packs/${pack.id}`, packForm(pack, [a]));
  assert.deepEqual(inPack(pack), [a.id]);
  assert.equal(await early.get(fileOf(b)), 200);
  assert.equal(await (await buy([pack])).get(fileOf(b)), 404, 'later buyers do not get it');

  const admin = await adminBrowser();
  await admin.post(`/admin/delete/${b.id}`);
  assert.equal(row(b.id).status, 'archived', 'a tool someone owns is kept');
  await admin.post(`/admin/delete/${pack.id}`);
  assert.equal(row(pack.id).status, 'archived');
  assert.equal(await early.get(fileOf(b)), 200);
  assert.equal(await early.get(), 200, 'the ZIP still works');
});

test('a draft tool stays out of the pack until it is live', async () => {
  const a = makeProduct(), draft = makeProduct({ status: 'draft', title: 'Secret Draft', sell_alone: 0 });
  const pack = makePack([a, draft]);
  assert.doesNotMatch((await new Browser().get(`/pack/${pack.slug}`)).text, /Secret Draft/);
  const bought = await buy([pack]);
  assert.equal(await bought.get(fileOf(draft)), 404);
  await saveItem(`tools/${draft.id}`, { title: 'Secret Draft', status: 'published', packs: pack.id });
  assert.equal(await bought.get(fileOf(draft)), 200);
  assert.match((await new Browser().get(`/pack/${pack.slug}`)).text, /Secret Draft/);
});

test('the download limit counts each file by itself', async () => {
  saveSettings({ download_limit: '2' });
  const a = makeProduct(), b = makeProduct();
  const { get, order } = await buy([makePack([a, b])]);
  for (const expected of [200, 200, 403]) { assert.equal(await get(fileOf(a)), expected); nextDay(); }
  assert.equal(await get(fileOf(b)), 200, 'the other tool is not used up');
  for (const expected of [200, 200, 403]) { assert.equal(await get(), expected, 'the ZIP is counted by itself too'); nextDay(); }
  await (await adminBrowser()).post(`/admin/orders/${order.id}/reset`);
  assert.deepEqual([await get(fileOf(a)), await get()], [200, 200]);
  saveSettings({ download_limit: '10' });
});

test('the cart never charges twice for the same tool', async () => {
  const a = makeProduct({ price: 20000 }), b = makeProduct({ price: 30000 }), c = makeProduct({ price: 40000 });
  const small = makePack([a, b], { price: 40000 }), big = makePack([a, b, c], { price: 60000 });
  const shopper = new Browser();
  const add = async (p) => { await shopper.post('/cart/add', { product: p.id }); return cartOf(shopper); };
  assert.deepEqual(await add(a), [a.id]);
  assert.deepEqual(await add(small), [small.id], 'the pack replaces the tool');
  assert.match(shopper.flash().text, /is part of the .* so we took it out/);
  assert.deepEqual(await add(b), [small.id], 'a tool that is already covered is not added');
  assert.match(shopper.flash().text, /already part of/);
  assert.deepEqual(await add(big), [big.id]);
  const { order } = await checkout([], { browser: shopper, expected: big.price });
  assert.deepEqual(items(order).map((i) => i.product_id), [big.id]);
});

test('a bigger pack is offered with the right difference', async () => {
  const a = makeProduct({ price: 20000 }), b = makeProduct({ price: 30000 }), c = makeProduct({ price: 40000 });
  const small = makePack([a, b], { price: 40000 }), big = makePack([a, b, c], { price: 65000 });
  const offer = (...list) => { const x = biggerPack(purchasable(list.map((p) => p.id)), list.reduce((s, p) => s + p.price, 0)); return x && [x.pack.id, x.more, x.extra]; };
  assert.deepEqual(offer(a), [small.id, 1, 20000]);
  assert.deepEqual(offer(small), [big.id, 1, 25000]);
  assert.equal(offer(big), null);
  const shopper = new Browser();
  await shopper.post('/cart/add', { product: small.id });
  assert.match((await shopper.get('/cart')).text.replace(/\s+/g, ' '), /1 more tool for ₹250 more/);
});

test('a buy link sells one pack and leaves the cart alone', async () => {
  const other = makeProduct(), pack = makePack([makeProduct(), makeProduct()]);
  const shopper = new Browser();
  await shopper.post('/cart/add', { product: other.id });
  assert.match((await shopper.get(`/buy/${pack.slug}`)).text, new RegExp(pack.title));
  const res = await shopper.post(`/buy/${pack.slug}`, { name: 'Link Buyer', email: 'link@example.com', state: 'Kerala', agree: '1', method: 'razorpay', expected: pack.price });
  const order = db.get('SELECT * FROM orders WHERE token = ?', /\/pay\/(.+)$/.exec(res.to)[1]);
  assert.deepEqual(items(order).map((i) => i.product_id), [pack.id]);
  assert.deepEqual(cartOf(shopper), [other.id]);
});

test('an empty pack cannot go live, and goes off sale when nothing is left in it', async () => {
  const empty = await saveItem('packs/new', { title: 'Hollow Pack', price: '100', status: 'published' });
  assert.equal(row(empty.id).status, 'draft');
  assert.match(empty.says, /Saved as a draft/);
  const tool = makeProduct({ sell_alone: 0 });
  await saveItem(`packs/${empty.id}`, { title: 'Hollow Pack', price: '100', status: 'published', tools: tool.id });
  assert.equal(row(empty.id).status, 'published');
  const off = await saveItem(`tools/${tool.id}`, { title: tool.title, status: 'archived', packs: empty.id });
  assert.equal(row(empty.id).status, 'draft');
  assert.match(off.says, /Hollow Pack had nothing left inside/);
  assert.equal((await new Browser().get('/pack/hollow-pack')).status, 404);
});

test('only one pack leads the store', async () => {
  const t = makeProduct();
  const first = makePack([t]), second = makePack([t], { price: 100 });
  await saveItem(`packs/${first.id}`, packForm(first, [t], { featured: '1' }));
  await saveItem(`packs/${second.id}`, packForm(second, [t], { featured: '1' }));
  assert.deepEqual([row(first.id).featured, row(second.id).featured], [0, 1]);
  assert.match((await new Browser().get('/contact')).text, new RegExp(`href="/buy/${second.slug}"`));
});

test('the button at the top of a page sells the pack it is about', async () => {
  const t = makeProduct();
  const main = makePack([t], { title: 'Main Pack', price: 149900 }), small = makePack([t], { title: 'Small Pack', price: 49900 });
  await saveItem(`packs/${main.id}`, packForm(main, [t], { featured: '1' }));
  const top = async (url) => /<div class="acts">.*?<\/div>/s.exec((await new Browser().get(url)).text)[0];
  main.slug = row(main.id).slug;
  for (const [p, price] of [[main, '₹1,499'], [small, '₹499']]) {
    const bar = await top(`/pack/${p.slug}`);
    assert.deepEqual(bar.match(/\/buy\/[^"]+/g), [`/buy/${p.slug}`], 'on a pack page it buys that pack');
    assert.ok(bar.includes(price) && bar.includes('later'), 'with its price, once the first button is out of sight');
  }
  for (const url of ['/tools', `/tool/${t.slug}`, '/contact']) assert.match(await top(url), new RegExp(`/buy/${main.slug}".*Get the Main Pack.*₹1,499`, 's'), 'elsewhere it names the pack');
  assert.doesNotMatch(await top('/packs'), /\/buy\//, 'the list of packs has a button for each');
});

test('the editor keeps your work and points at the mistake', async () => {
  const count = () => db.get('SELECT COUNT(*) AS n FROM products').n;
  const before = count();
  const wrong = async (to, fields) => { const r = await saveItem(to, fields, { quiet: true }); assert.equal(r.status, 400); return r.json.field; };
  assert.equal(await wrong('packs/new', { title: 'No price' }), 'price');
  assert.equal(await wrong('packs/new', { title: 'Odd price', price: 'ten' }), 'price');
  assert.equal(await wrong('packs/new', { title: 'Too cheap', price: '0.50' }), 'price');
  assert.equal(await wrong('packs/new', { title: 'X', price: '10' }), 'title');
  assert.equal(await wrong('packs/new', { title: 'Was lower', price: '10', compare_price: '5' }), 'compare_price');
  assert.equal(await wrong('tools/new', { title: 'Bad video', video_url: 'https://example.com/video' }), 'video_url');
  assert.equal(await wrong('tools/new', { title: 'Alone without price', sell_alone: '1' }), 'price');
  assert.equal(count(), before, 'nothing half-saved');
  assert.deepEqual(fs.readdirSync(paths.tmp), []);

  const good = await saveItem('packs/new', { title: 'Quiet Save', price: '0', status: 'draft' }, { quiet: true });
  assert.equal(good.status, 200);
  assert.equal(good.json.to, `/admin/packs/${good.id}`);
  // Without scripts the same form comes back with what was typed.
  const page = await saveItem('packs/new', { title: 'Typed Name', price: '' });
  assert.equal(page.status, 400);
  assert.match(page.text, /value="Typed Name"/);
});

test('removing the samples leaves your own work alone', async () => {
  const mine = makeProduct({ title: 'Mine' }), sample = makeProduct({ sample: 1 }), owned = makeProduct({ sample: 1 });
  const samplePack = makePack([sample, owned], { sample: 1 });
  const { get } = await buy([owned]);
  await (await adminBrowser()).post('/admin/samples/remove');
  assert.equal(row(sample.id), undefined);
  assert.equal(row(samplePack.id), undefined);
  assert.equal(row(mine.id).status, 'published');
  assert.equal(row(owned.id).status, 'archived', 'a sample someone bought is kept for them');
  assert.equal(await get(fileOf(owned)), 200);
});

test('the order email lists the pack and its tools, and nothing typed by a buyer can break it', async () => {
  const pack = makePack([makeProduct({ title: 'Mail <b>Tool</b>' })], { title: 'Mail Pack' });
  const { order } = await buy([pack], { name: '<img src=x> Eve', email: 'mail@example.com' });
  let mail;
  for (let i = 0; i < 40 && !mail; i++) {
    await new Promise((r) => setTimeout(r, 25));
    mail = fs.readdirSync(paths.outbox).map((f) => fs.readFileSync(path.join(paths.outbox, f), 'utf8')).find((m) => m.includes(order.token) && m.includes('</html>'));
  }
  assert.match(mail, /Your Mail Pack is ready/);
  assert.match(mail, /Mail &lt;b&gt;Tool/);
  assert.match(mail, new RegExp(`/order/${order.token}"`));
  assert.doesNotMatch(mail, /<img|undefined|NaN/);
});

test('store colours can be changed, and only to a theme that exists', async () => {
  const admin = await adminBrowser();
  const { THEMES } = await import('../src/themes.js');
  const home = async () => (await new Browser().get('/')).text;
  await admin.post('/admin/settings/store', { store_name: 'Packful', theme: 'mango' });
  assert.ok((await home()).includes(`--bg:${THEMES.mango.bg}`));
  await admin.post('/admin/settings/store', { store_name: 'Packful', theme: '"><script>' });
  assert.doesNotMatch(await home(), /"><script>"/);
  assert.match(await home(), /<html[^>]+style="--bg:#[0-9a-f]{6};/);
});

test('pictures of a big pack show every kind of tool, and buttons read well for any name', async () => {
  const { pickSome, named, getIt, PILE } = await import('../src/util.js');
  const tools = Array.from({ length: 24 }, (_, i) => ({ id: i, category_slug: ['illustrator', 'photoshop', 'excel'][Math.floor(i / 8)] }));
  const some = pickSome(tools);
  assert.equal(some.length, PILE);
  assert.deepEqual([...new Set(some.map((t) => t.category_slug))], ['illustrator', 'photoshop', 'excel'], 'every kind, in the usual order');
  assert.deepEqual(pickSome(tools.slice(0, 3)), tools.slice(0, 3), 'a small pack shows everything');
  assert.deepEqual(pickSome([]), []);

  assert.equal(named('Design Pack'), 'the Design Pack');
  assert.equal(named('Everything'), 'Everything');
  assert.equal(named('The Office Kit'), 'The Office Kit');
  assert.equal(getIt({ title: 'Design Pack' }), 'Get the Design Pack');
  assert.equal(getIt({ title: 'Small Business Starter Pack With A Long Name' }), 'Get this pack');
});
