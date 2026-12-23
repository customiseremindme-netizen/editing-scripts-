import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, stop, Browser, makeProduct, checkout, pay, sign, hook, reload, items, fileOf, gateway, adminBrowser } from './helpers.js';
// Loaded after the helpers, which point the app at a temporary data folder first.
const { saveSettings } = await import('../src/settings.js');

after(stop);
const confirm = (browser, order, payment, secret = 'secret') =>
  browser.post(`/pay/${order.token}/razorpay`, { razorpay_payment_id: payment.id, razorpay_signature: sign(`${order.gateway_order_id}|${payment.id}`, secret) });

test('a Razorpay order is paid only after a valid signature and a captured payment', async () => {
  const p = makeProduct({ price: 49900 });
  const { browser, order } = await checkout([p]);
  assert.equal(order.status, 'pending');
  assert.equal(gateway.orders.get(order.gateway_order_id).amount, 49900);

  const [item] = items(order);
  const url = `/download/${item.download_token}/${fileOf(p).id}`;
  assert.equal((await browser.get(url)).status, 403, 'no download before payment');

  await confirm(browser, order, { id: 'pay_forged' }, 'wrong-secret');
  assert.equal(reload(order).status, 'pending', 'forged signature is refused');

  // A valid signature with no completed payment behind it is not enough.
  await confirm(browser, order, pay(order, { status: 'failed' }));
  assert.equal(reload(order).status, 'pending');

  const done = await confirm(browser, order, pay(order));
  assert.equal(done.to, `/order/${order.token}`);
  const paid = reload(order);
  assert.equal(paid.status, 'paid');
  assert.match(paid.invoice_number, /^INV\/\d\d-\d\d\/\d{4}$/);
  assert.equal(browser.jar.has('cart'), false, 'cart is emptied');
  const file = await browser.get(url);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-disposition'), /attachment/);
});

test('an authorised payment is captured', async () => {
  const { browser, order } = await checkout([makeProduct()]);
  const p = pay(order, { status: 'authorized' });
  await confirm(browser, order, p);
  assert.ok(gateway.captures.includes(p.id));
  assert.equal(reload(order).status, 'paid');
});

test('the webhook completes an order when the buyer never comes back, and repeats do nothing', async () => {
  const { order } = await checkout([makeProduct()]);
  const p = pay(order);
  assert.equal((await hook('payment.captured', p, 'wrong')).status, 400);
  assert.equal(reload(order).status, 'pending');
  assert.equal((await hook('payment.captured', p)).status, 200);
  const first = reload(order);
  assert.equal(first.status, 'paid');
  await hook('order.paid', p);
  await hook('payment.captured', p);
  assert.equal(reload(order).invoice_number, first.invoice_number);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND text LIKE 'Paid%'", order.id).n, 1);
});

test('a payment for the wrong amount does not release the files', async () => {
  const { order } = await checkout([makeProduct({ price: 99900 })]);
  await hook('payment.captured', pay(order, { amount: 100 }));
  assert.equal(reload(order).status, 'pending');
});

test('opening the order page finds a payment that was missed', async () => {
  const { browser, order } = await checkout([makeProduct()]);
  pay(order);
  assert.match((await browser.get(`/order/${order.token}`)).text, /Your files are ready/);
});

test('if Razorpay is down, checkout explains it and leaves no open order', async () => {
  gateway.down = true;
  const { res } = await checkout([makeProduct()]);
  gateway.down = false;
  assert.equal(res.status, 502);
  assert.match(res.text, /Payment service error/);
  assert.equal(db.get('SELECT status FROM orders ORDER BY id DESC LIMIT 1').status, 'cancelled');
});

test('the price comes from the server, not the form', async () => {
  const { res, order } = await checkout([makeProduct({ price: 99900 })], { expected: 100 });
  assert.equal(order, undefined);
  assert.match(res.text, /total has changed to ₹999/);
});

test('free products skip payment and get no invoice number', async () => {
  const { order, res } = await checkout([makeProduct({ price: 0 })]);
  assert.equal(res.to, `/order/${order.token}`);
  assert.equal(order.status, 'paid');
  assert.equal(order.invoice_number, null);
});

test('invoice numbers run in sequence with no gaps', async () => {
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const { order } = await checkout([makeProduct()]);
    await hook('payment.captured', pay(order));
    seen.push(Number(reload(order).invoice_number.split('/')[2]));
  }
  assert.deepEqual(seen, [seen[0], seen[0] + 1, seen[0] + 2]);
});

test('direct UPI waits for the admin before releasing files', async () => {
  saveSettings({ upi_enabled: '1', upi_id: 'store@okbank' });
  const p = makeProduct();
  const { browser, order } = await checkout([p], { method: 'upi' });
  assert.match((await browser.get(`/pay/${order.token}`)).text, /store@okbank/);
  await browser.post(`/pay/${order.token}/upi`, { reference: '12' });
  assert.equal(reload(order).status, 'pending', 'too short to be a reference');
  await browser.post(`/pay/${order.token}/upi`, { reference: '412345678901' });
  assert.equal(reload(order).status, 'review');
  const url = `/download/${items(order)[0].download_token}/${fileOf(p).id}`;
  assert.equal((await browser.get(url)).status, 403);
  await (await adminBrowser()).post(`/admin/orders/${order.id}/paid`, { reference: '412345678901' });
  assert.equal(reload(order).status, 'paid');
  assert.equal((await browser.get(url)).status, 200);
});

test('test payments cannot be used unless they are switched on', async () => {
  const { order } = await checkout([makeProduct()], { method: 'test' });
  assert.equal(order, undefined);
  const real = await checkout([makeProduct()]);
  await real.browser.post(`/pay/${real.order.token}/test`);
  assert.equal(reload(real.order).status, 'pending');
});

test('a refund goes to Razorpay for the full amount and turns off downloads', async () => {
  const p = makeProduct({ price: 59900 });
  const { browser, order } = await checkout([p]);
  const payment = pay(order);
  await hook('payment.captured', payment);
  const admin = await adminBrowser();
  await admin.post(`/admin/orders/${order.id}/refund`);
  assert.deepEqual(gateway.refunds.filter((r) => r.payment === payment.id).map((r) => r.amount), [59900]);
  assert.equal(reload(order).status, 'refunded');
  assert.equal((await browser.get(`/download/${items(order)[0].download_token}/${fileOf(p).id}`)).status, 403);
  await admin.post(`/admin/orders/${order.id}/refund`);
  assert.equal(gateway.refunds.filter((r) => r.payment === payment.id).length, 1, 'a second click does not refund twice');
});

test('a partial refund in Razorpay leaves the downloads on', async () => {
  const { order } = await checkout([makeProduct()]);
  const p = pay(order);
  await hook('payment.captured', p);
  await hook('refund.processed', { ...p, amount_refunded: 100 });
  assert.equal(reload(order).status, 'paid');
  await hook('refund.processed', { ...p, amount_refunded: p.amount });
  assert.equal(reload(order).status, 'refunded');
});

test('GST is split by state and frozen on the invoice', async () => {
  saveSettings({ gst_enabled: '1', gstin: '33ABCDE1234F1Z5', gst_rate: '18', seller_state: 'Tamil Nadu', legal_name: 'Test Traders' });
  const same = await checkout([makeProduct({ price: 118000 })]);
  await hook('payment.captured', pay(same.order));
  const a = reload(same.order);
  assert.deepEqual([a.taxable, a.cgst, a.sgst, a.igst], [100000, 9000, 9000, 0]);
  const other = await checkout([makeProduct({ price: 118000 })], { state: 'Kerala' });
  await hook('payment.captured', pay(other.order));
  assert.equal(reload(other.order).igst, 18000);
  saveSettings({ gst_enabled: '0', legal_name: 'New Name' });
  const page = await new Browser().get(`/order/${a.token}/invoice`);
  assert.match(page.text, /Tax invoice/);
  assert.match(page.text, /Test Traders/);
});
