import crypto from 'node:crypto';
import { config } from '../config.js';
import { UserError } from '../util.js';

const rp = config.razorpay;
export const razorpayReady = () => Boolean(rp.keyId && rp.keySecret);

async function call(method, route, body) {
  let res;
  try {
    res = await fetch(rp.apiBase + route, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${rp.keyId}:${rp.keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    console.error('Razorpay unreachable:', err.message);
    throw new UserError('The payment service is not responding. Please try again in a minute.', 502);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Razorpay error:', method, route, res.status, data?.error?.description);
    const err = new UserError(`Payment service error: ${data?.error?.description || res.status}`, 502);
    err.gatewayStatus = res.status;
    throw err;
  }
  return data;
}

export const createGatewayOrder = (order) =>
  call('POST', '/orders', { amount: order.total, currency: 'INR', receipt: order.number, notes: { order: order.number } });

export const gatewayPayments = async (gatewayOrderId) => (await call('GET', `/orders/${encodeURIComponent(gatewayOrderId)}/payments`)).items || [];

export const capturePayment = (id, amount) => call('POST', `/payments/${encodeURIComponent(id)}/capture`, { amount, currency: 'INR' });

export const refundPayment = (id, amount) => call('POST', `/payments/${encodeURIComponent(id)}/refund`, { amount, speed: 'normal' });

const matches = (payload, secret, signature) => {
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(payload).digest('hex'));
  const given = Buffer.from(String(signature || ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
};

export const validCheckoutSignature = (gatewayOrderId, paymentId, signature) =>
  matches(`${gatewayOrderId}|${paymentId}`, rp.keySecret, signature);

export const validWebhookSignature = (rawBody, signature) => Boolean(rp.webhookSecret) && matches(rawBody, rp.webhookSecret, signature);
