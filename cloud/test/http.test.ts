// HTTP API, Razorpay webhook handling and the owners' dashboard.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/http/app.js';
import { startOfIstDay } from '../src/http/dashboard.js';
import { DEVICE, logger, makeService } from './helpers.js';

const SECRET = 'whsec_test';
const ADMIN = { user: 'admin', password: 'admin-password-123' };
const QR = new Map([['qr_250', 250], ['qr_500', 500], ['qr_1000', 1000]]);

async function start(opts: { online?: boolean; mode?: 'mock' | 'razorpay'; login?: boolean } = {}) {
  const svc = await makeService(opts);
  const app = createApp({
    db: svc.db, orders: svc.orders, logger, deviceId: DEVICE,
    payments: opts.mode === 'mock' ? { mode: 'mock' } : { mode: 'razorpay', keyId: 'rzp_test_key', keySecret: 'secret', webhookSecret: SECRET },
    qrCodes: QR, admin: opts.login === false ? undefined : ADMIN, orderRateLimit: 1000, now: svc.clock.now,
  });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = () => new Promise((r) => server.close(r));
  return { ...svc, base, stop };
}

function webhook(base: string, body: object, opts: { eventId?: string; secret?: string } = {}) {
  const raw = JSON.stringify(body);
  const sig = createHmac('sha256', opts.secret ?? SECRET).update(raw).digest('hex');
  return fetch(`${base}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Razorpay-Signature': sig,
      ...(opts.eventId ? { 'X-Razorpay-Event-Id': opts.eventId } : {}),
    },
    body: raw,
  });
}

const qrCredited = (qrId: string, paymentId: string, amount: number) => ({
  entity: 'event',
  event: 'qr_code.credited',
  payload: {
    payment: { entity: { id: paymentId, amount, status: 'captured', order_id: null } },
    qr_code: { entity: { id: qrId } },
  },
});

const basic = (u: string, p: string) => ({ Authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') });

test('GET /api/machine shows state and prices', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await fetch(`${s.base}/api/machine`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    deviceId: DEVICE, online: true, busy: false, ordersWaiting: 0, paymentMode: 'razorpay',
    products: [{ ml: 250, amountPaise: 300 }, { ml: 500, amountPaise: 500 }, { ml: 1000, amountPaise: 1000 }],
  });
});

test('POST /api/orders returns the order and Razorpay checkout details; GET shows its status', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await fetch(`${s.base}/api/orders`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ml: 500 }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as any;
  assert.equal(body.order.status, 'awaiting_payment');
  assert.deepEqual(body.payment, { mode: 'razorpay', keyId: 'rzp_test_key', orderId: 'order_test1', amount: 500, currency: 'INR' });

  const got = (await (await fetch(`${s.base}/api/orders/${body.order.orderId}`)).json()) as any;
  assert.equal(got.status, 'awaiting_payment');
  assert.equal(got.ml, 500);
});

test('POST /api/orders rejects a bad volume and an offline machine', async (t) => {
  const s = await start({ online: false });
  t.after(s.stop);
  const post = (body: object) =>
    fetch(`${s.base}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const bad = await post({ ml: 750 });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { status: 'invalid_request' });
  const off = await post({ ml: 250 });
  assert.equal(off.status, 409);
  assert.deepEqual(await off.json(), { status: 'machine_offline' });
});

test('GET /api/orders/:id for an unknown order is 404', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await fetch(`${s.base}/api/orders/o_nope`);
  assert.equal(res.status, 404);
});

test('webhook with a wrong signature is rejected and changes nothing', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await webhook(s.base, qrCredited('qr_500', 'pay_x', 500), { secret: 'wrong' });
  assert.equal(res.status, 400);
  assert.equal((await s.db.query('SELECT 1 FROM orders')).rows.length, 0);
});

test('qr_code.credited dispenses the matching volume; a redelivery is ignored', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await webhook(s.base, qrCredited('qr_500', 'pay_q1', 500), { eventId: 'evt_1' });
  assert.equal(res.status, 200);
  assert.equal(s.sent.length, 1);
  assert.equal((s.sent[0]!.cmd as any).ml, 500);

  const again = await webhook(s.base, qrCredited('qr_500', 'pay_q1', 500), { eventId: 'evt_1' });
  assert.deepEqual(await again.json(), { status: 'duplicate' });
  // Same payment under a different event id (e.g. another event type) still makes one order.
  await webhook(s.base, qrCredited('qr_500', 'pay_q1', 500), { eventId: 'evt_2' });
  assert.equal((await s.db.query('SELECT 1 FROM orders')).rows.length, 1);
  assert.equal(s.sent.length, 1);
});

test('payment to an unknown QR code is acknowledged and ignored', async (t) => {
  const s = await start();
  t.after(s.stop);
  const res = await webhook(s.base, qrCredited('qr_other', 'pay_u', 500), { eventId: 'evt_u' });
  assert.equal(res.status, 200);
  assert.equal((await s.db.query('SELECT 1 FROM orders')).rows.length, 0);
});

test('order.paid sends the app order to the machine', async (t) => {
  const s = await start();
  t.after(s.stop);
  const created = (await (await fetch(`${s.base}/api/orders`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ml: 250 }),
  })).json()) as any;
  const res = await webhook(s.base, {
    event: 'order.paid',
    payload: {
      payment: { entity: { id: 'pay_a1', amount: 300, order_id: created.payment.orderId } },
      order: { entity: { id: created.payment.orderId } },
    },
  }, { eventId: 'evt_a1' });
  assert.equal(res.status, 200);
  const got = (await (await fetch(`${s.base}/api/orders/${created.order.orderId}`)).json()) as any;
  assert.equal(got.status, 'dispensing');
});

test('refund.failed marks a refunded order REFUND_FAILED', async (t) => {
  const s = await start({ online: false });
  t.after(s.stop);
  await webhook(s.base, qrCredited('qr_250', 'pay_r1', 300), { eventId: 'evt_r0' });
  const [order] = await s.orders.listOrders();
  assert.equal(order!.status, 'REFUNDED');
  await webhook(s.base, {
    event: 'refund.failed', payload: { refund: { entity: { id: order!.refund_id, payment_id: 'pay_r1' } } },
  }, { eventId: 'evt_r1' });
  assert.equal((await s.orders.getOrder(order!.id))!.status, 'REFUND_FAILED');
});

test('dashboard with login: needs the password; shows orders and can refund', async (t) => {
  const s = await start();
  t.after(s.stop);
  assert.equal((await fetch(`${s.base}/dashboard`)).status, 401);
  assert.equal((await fetch(`${s.base}/dashboard`, { headers: basic('admin', 'wrong-password-xx') })).status, 401);
  const old = await fetch(`${s.base}/admin`, { redirect: 'manual' });
  assert.equal(old.status, 302);
  assert.equal(old.headers.get('location'), '/dashboard');

  const order = await s.orders.recordQrPayment({ deviceId: DEVICE, ml: 500, amountPaise: 500, paymentId: 'pay_ad' });
  await s.orders.onDeviceEvent(DEVICE, { type: 'done', orderId: order.id, ml: 500 });

  const page = await fetch(`${s.base}/dashboard`, { headers: basic(ADMIN.user, ADMIN.password) });
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests/);
  const html = await page.text();
  assert.match(html, new RegExp(order.id));
  assert.match(html, />Done</);
  assert.match(html, />Refund</);

  const res = await fetch(`${s.base}/dashboard/orders/${order.id}/refund`, {
    method: 'POST', headers: { ...basic(ADMIN.user, ADMIN.password), Accept: 'application/json' },
  });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).status, 'REFUNDED');
});

test('open dashboard (no login): today\'s numbers, CSV, and only failed refunds can be retried', async (t) => {
  const s = await start({ login: false, online: false });
  t.after(s.stop);
  // Machine offline: the QR payment is refunded, then the refund fails.
  await webhook(s.base, qrCredited('qr_250', 'pay_o1', 300), { eventId: 'evt_o0' });
  const [failed] = await s.orders.listOrders();
  await webhook(s.base, {
    event: 'refund.failed', payload: { refund: { entity: { id: failed!.refund_id, payment_id: 'pay_o1' } } },
  }, { eventId: 'evt_o1' });
  assert.equal((await s.orders.getOrder(failed!.id))!.status, 'REFUND_FAILED');
  // A finished order.
  await s.orders.onDeviceStatus(DEVICE, { online: true, state: 'IDLE', rssi: -71 });
  const done = await s.orders.recordQrPayment({ deviceId: DEVICE, ml: 1000, amountPaise: 1000, paymentId: 'pay_o2' });
  await s.orders.onDeviceEvent(DEVICE, { type: 'done', orderId: done.id, ml: 1000 });

  const page = await fetch(`${s.base}/dashboard`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Machine WD001 online/);
  assert.match(html, /good \(-71 dBm\)/);
  assert.match(html, /<div>Sales<\/div><strong>₹13<\/strong>/);
  assert.match(html, /<div>Orders<\/div><strong>2<\/strong>/);
  assert.match(html, /<div>Water dispensed<\/div><strong>1 L<\/strong>/);
  assert.match(html, /<div>Refunds<\/div><strong>1 · ₹3<\/strong>/);
  assert.match(html, />Retry refund</);
  assert.doesNotMatch(html, />Refund</);
  assert.equal((await fetch(`${s.base}/dashboard/logo.png`)).headers.get('content-type'), 'image/png');

  const csv = await fetch(`${s.base}/dashboard/orders.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  const lines = (await csv.text()).trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^paid_at_ist,order_id,paid_by,ml,amount_rupees,status/);
  assert.ok(lines.some((l) => l.includes(done.id) && l.includes(',10.00,DONE,1000,')));

  const json = { Accept: 'application/json' };
  const refused = await fetch(`${s.base}/dashboard/orders/${done.id}/refund`, { method: 'POST', headers: json });
  assert.equal(refused.status, 403);
  assert.equal((await s.orders.getOrder(done.id))!.status, 'DONE');
  const retried = await fetch(`${s.base}/dashboard/orders/${failed!.id}/refund`, { method: 'POST', headers: json });
  assert.equal(retried.status, 200);
  assert.notEqual(((await retried.json()) as any).status, 'REFUND_FAILED');
});

test('the dashboard day starts at midnight India time', () => {
  // 15 Dec 2026 00:10 IST = 14 Dec 18:40 UTC; the day started 14 Dec 18:30 UTC.
  assert.equal(startOfIstDay(new Date('2026-12-14T18:40:00Z')).toISOString(), '2026-12-14T18:30:00.000Z');
  // 14 Dec 2026 23:50 IST = 14 Dec 18:20 UTC; that day started 13 Dec 18:30 UTC.
  assert.equal(startOfIstDay(new Date('2026-12-14T18:20:00Z')).toISOString(), '2026-12-13T18:30:00.000Z');
});

// ---- Simulated payments (PAYMENT_MODE=mock)

const postJson = (url: string, body?: object) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('mock mode: order says mode mock; Pay sends it to the machine', async (t) => {
  const s = await start({ mode: 'mock' });
  t.after(s.stop);
  const machine = (await (await fetch(`${s.base}/api/machine`)).json()) as any;
  assert.equal(machine.paymentMode, 'mock');

  const created = (await (await postJson(`${s.base}/api/orders`, { ml: 1000 })).json()) as any;
  assert.deepEqual(created.payment, { mode: 'mock', amount: 1000, currency: 'INR' });

  const paid = await postJson(`${s.base}/api/orders/${created.order.orderId}/mock-pay`);
  assert.equal(paid.status, 200);
  assert.equal(((await paid.json()) as any).status, 'dispensing');
  assert.equal(s.sent.length, 1);

  // Paying twice does not dispense twice.
  await postJson(`${s.base}/api/orders/${created.order.orderId}/mock-pay`);
  assert.equal(s.sent.length, 1);
});

test('mock mode: simulated machine QR payment', async (t) => {
  const s = await start({ mode: 'mock' });
  t.after(s.stop);
  const res = await postJson(`${s.base}/api/mock/qr-payment`, { ml: 250 });
  assert.equal(res.status, 201);
  assert.equal(((await res.json()) as any).ml, 250);
  assert.equal(s.sent.length, 1);
  assert.equal((await postJson(`${s.base}/api/mock/qr-payment`, { ml: 300 })).status, 400);
  assert.equal((await postJson(`${s.base}/api/mock/qr-payment`, { ml: 250, deviceId: 'NOPE' })).status, 404);
});

test('mock mode: simulated machine screen, dummy QR and UPI payment page', async (t) => {
  const s = await start({ mode: 'mock' });
  t.after(s.stop);

  const page = await fetch(`${s.base}/sim/machine`);
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy') ?? '';
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce, csp);
  assert.match(await page.text(), new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, '\\$&')}">`));

  // The QR is an SVG pointing at the UPI page for that volume.
  const qr = await fetch(`${s.base}/sim/qr/500.svg`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(await qr.text(), /<svg/);
  assert.equal((await fetch(`${s.base}/sim/qr/300.svg`)).status, 404);

  const upi = await fetch(`${s.base}/sim/upi/qr/500`);
  assert.equal(upi.status, 200);
  const html = await upi.text();
  for (const text of ['Google Pay', 'PhonePe', 'Paytm', 'Other UPI app', 'Simulate failed payment', 'Cancel', '₹5']) {
    assert.ok(html.includes(text), text);
  }

  // The machine page notes the time, then watches for QR orders paid after it.
  const { now } = (await (await fetch(`${s.base}/sim/qr-orders`)).json()) as any;
  s.clock.advance(1000);
  const paid = await postJson(`${s.base}/sim/upi/qr/500/pay`);
  assert.equal(paid.status, 201);
  const order = (await paid.json()) as any;
  assert.equal(order.ml, 500);
  assert.equal(order.amountPaise, 500);
  assert.equal(s.sent.length, 1);

  const seen = (await (await fetch(`${s.base}/sim/qr-orders?since=${encodeURIComponent(now)}`)).json()) as any;
  assert.deepEqual(seen.orders.map((o: any) => o.orderId), [order.orderId]);
  assert.equal((await fetch(`${s.base}/sim/qr-orders?since=nonsense`)).status, 400);
  assert.equal((await postJson(`${s.base}/sim/upi/qr/300/pay`)).status, 404);
});

test('mock mode: no Razorpay webhook; razorpay mode: no mock endpoints', async (t) => {
  const mock = await start({ mode: 'mock' });
  t.after(mock.stop);
  assert.equal((await postJson(`${mock.base}/webhooks/razorpay`, {})).status, 404);

  const real = await start({ mode: 'razorpay' });
  t.after(real.stop);
  const created = (await (await postJson(`${real.base}/api/orders`, { ml: 250 })).json()) as any;
  assert.equal((await postJson(`${real.base}/api/orders/${created.order.orderId}/mock-pay`)).status, 404);
  assert.equal((await postJson(`${real.base}/api/mock/qr-payment`, { ml: 250 })).status, 404);
  assert.equal((await fetch(`${real.base}/sim/machine`)).status, 404);
  assert.equal((await postJson(`${real.base}/sim/upi/qr/250/pay`)).status, 404);
});
