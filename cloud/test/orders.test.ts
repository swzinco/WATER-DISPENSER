// Order lifecycle rules (ARCHITECTURE.md §4) against a real PostgreSQL schema.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DispenseCommand } from '../src/devices/messages.js';
import { DEVICE, makeService } from './helpers.js';

let pay = 0;
const qr = (ml: number, amountPaise: number, paymentId = `pay_${++pay}`) => ({ deviceId: DEVICE, ml, amountPaise, paymentId });

test('QR payment is sent to the machine, acknowledged and completed', async () => {
  const { orders, sent, clock } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 500));
  assert.equal(order.status, 'SENT');
  assert.equal(sent.length, 1);
  const cmd = sent[0]!.cmd as DispenseCommand;
  assert.deepEqual(cmd, {
    type: 'dispense', orderId: order.id, ml: 500, source: 'qr', expiresAt: Math.floor(clock.t / 1000) + 45,
  });

  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: order.id });
  assert.equal((await orders.getOrder(order.id))!.status, 'DISPENSING');
  await orders.onDeviceEvent(DEVICE, { type: 'done', orderId: order.id, ml: 502 });
  const done = (await orders.getOrder(order.id))!;
  assert.equal(done.status, 'DONE');
  assert.equal(done.dispensed_ml, 502);
});

test('the same payment notified twice creates one order', async () => {
  const { orders, db, sent } = await makeService();
  const a = await orders.recordQrPayment(qr(250, 300, 'pay_dup'));
  const b = await orders.recordQrPayment(qr(250, 300, 'pay_dup'));
  assert.equal(a.id, b.id);
  const { rows } = await db.query('SELECT id FROM orders');
  assert.equal(rows.length, 1);
  assert.equal(sent.length, 1);
});

test('payment while the machine is offline is refunded in full', async () => {
  const { orders, gateway, sent } = await makeService({ online: false });
  const order = await orders.recordQrPayment(qr(1000, 1000, 'pay_off'));
  assert.equal(order.status, 'REFUNDED');
  assert.equal(order.fail_reason, 'MACHINE_OFFLINE');
  assert.deepEqual(gateway.refunds, [{ paymentId: 'pay_off', amountPaise: 1000, notes: { orderId: order.id, reason: 'MACHINE_OFFLINE' } }]);
  assert.equal(sent.length, 0);
});

test('a payment with the wrong amount is refunded, not dispensed', async () => {
  const { orders, sent } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 300));
  assert.equal(order.status, 'REFUNDED');
  assert.equal(order.fail_reason, 'AMOUNT_MISMATCH');
  assert.equal(sent.length, 0);
});

test('orders queue: the second is sent only after the first finishes', async () => {
  const { orders, sent } = await makeService();
  const first = await orders.recordQrPayment(qr(250, 300));
  const second = await orders.recordQrPayment(qr(500, 500));
  assert.equal(second.status, 'PAID');
  assert.equal(sent.length, 1);
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: first.id });
  await orders.onDeviceEvent(DEVICE, { type: 'done', orderId: first.id, ml: 250 });
  assert.equal((await orders.getOrder(second.id))!.status, 'SENT');
  assert.equal((sent[1]!.cmd as DispenseCommand).orderId, second.id);
});

test('no acknowledgement: refunded only after the command has expired plus the grace period', async () => {
  const { orders, clock, gateway } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 500));
  clock.advance(45_000 + 9_000);
  await orders.tick();
  assert.equal((await orders.getOrder(order.id))!.status, 'SENT');
  clock.advance(2_000);
  await orders.tick();
  const after = (await orders.getOrder(order.id))!;
  assert.equal(after.status, 'REFUNDED');
  assert.equal(after.fail_reason, 'NO_ACK');
  assert.equal(gateway.refunds.length, 1);
});

test('failure with less than half dispensed is refunded; with more it is PARTIAL (decision D3)', async () => {
  const { orders, gateway } = await makeService();
  const a = await orders.recordQrPayment(qr(1000, 1000));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: a.id });
  await orders.onDeviceEvent(DEVICE, { type: 'failed', orderId: a.id, reason: 'NO_FLOW', ml: 200 });
  assert.equal((await orders.getOrder(a.id))!.status, 'REFUNDED');

  const b = await orders.recordQrPayment(qr(1000, 1000));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: b.id });
  await orders.onDeviceEvent(DEVICE, { type: 'failed', orderId: b.id, reason: 'NO_FLOW', ml: 800 });
  const pb = (await orders.getOrder(b.id))!;
  assert.equal(pb.status, 'PARTIAL');
  assert.equal(pb.dispensed_ml, 800);
  assert.equal(gateway.refunds.length, 1);
});

test('no result after the machine accepted: refunded after T_max', async () => {
  const { orders, clock } = await makeService();
  const order = await orders.recordQrPayment(qr(250, 300));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: order.id });
  clock.advance(59_000);
  await orders.tick();
  assert.equal((await orders.getOrder(order.id))!.status, 'DISPENSING');
  clock.advance(2_000);
  await orders.tick();
  const after = (await orders.getOrder(order.id))!;
  assert.equal(after.status, 'REFUNDED');
  assert.equal(after.fail_reason, 'NO_RESULT');
});

test('a late "done" after a refund keeps the order refunded', async () => {
  const { orders, clock } = await makeService();
  const order = await orders.recordQrPayment(qr(250, 300));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: order.id });
  clock.advance(61_000);
  await orders.tick();
  await orders.onDeviceEvent(DEVICE, { type: 'done', orderId: order.id, ml: 250 });
  assert.equal((await orders.getOrder(order.id))!.status, 'REFUNDED');
});

test('BUSY puts the order back in the queue and it is sent again', async () => {
  const { orders, sent } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 500));
  await orders.onDeviceEvent(DEVICE, { type: 'failed', orderId: order.id, reason: 'BUSY', ml: 0 });
  assert.equal((await orders.getOrder(order.id))!.status, 'SENT');
  assert.equal(sent.length, 2);
});

test('DUPLICATE from the machine changes nothing', async () => {
  const { orders } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 500));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: order.id });
  await orders.onDeviceEvent(DEVICE, { type: 'failed', orderId: order.id, reason: 'DUPLICATE', ml: 0 });
  assert.equal((await orders.getOrder(order.id))!.status, 'DISPENSING');
});

test('queued orders are refunded when the machine goes offline', async () => {
  const { orders } = await makeService();
  await orders.recordQrPayment(qr(250, 300));
  const queued = await orders.recordQrPayment(qr(250, 300));
  await orders.onDeviceStatus(DEVICE, { online: false });
  const q = (await orders.getOrder(queued.id))!;
  assert.equal(q.status, 'REFUNDED');
  assert.equal(q.fail_reason, 'MACHINE_OFFLINE');
});

test('a paid order waiting too long in the queue is refunded', async () => {
  const { orders, clock } = await makeService({ timing: { queueMaxWaitMs: 30_000 } });
  const first = await orders.recordQrPayment(qr(1000, 1000));
  const queued = await orders.recordQrPayment(qr(250, 300));
  await orders.onDeviceEvent(DEVICE, { type: 'ack', orderId: first.id });
  clock.advance(29_000);
  await orders.tick();
  assert.equal((await orders.getOrder(queued.id))!.status, 'PAID');
  clock.advance(2_000);
  await orders.tick();
  const q = (await orders.getOrder(queued.id))!;
  assert.equal(q.status, 'REFUNDED');
  assert.equal(q.fail_reason, 'QUEUE_TIMEOUT');
  assert.equal((await orders.getOrder(first.id))!.status, 'DISPENSING');
});

test('app order: created unpaid, then paid through the webhook and sent', async () => {
  const { orders, gateway, sent } = await makeService();
  const { order, rzpOrderId } = await orders.createAppOrder(DEVICE, 1000);
  assert.equal(order.status, 'CREATED');
  assert.equal(order.rzp_order_id, rzpOrderId);
  assert.deepEqual(gateway.orders[0], {
    amountPaise: 1000, receipt: order.id, notes: { orderId: order.id, deviceId: DEVICE, ml: '1000' },
  });
  const paid = await orders.recordAppPayment({ rzpOrderId, paymentId: 'pay_app1', amountPaise: 1000 });
  assert.equal(paid!.status, 'SENT');
  assert.equal((sent[0]!.cmd as DispenseCommand).source, 'app');
});

test('app order is refused while the machine is offline', async () => {
  const { orders } = await makeService({ online: false });
  await assert.rejects(orders.createAppOrder(DEVICE, 250), { code: 'machine_offline' });
});

test('app order is refused for a volume that is not sold', async () => {
  const { orders } = await makeService();
  await assert.rejects(orders.createAppOrder(DEVICE, 750), { code: 'invalid_volume' });
});

test('unpaid app order expires, but a late payment is still honoured', async () => {
  const { orders, clock } = await makeService();
  const { order, rzpOrderId } = await orders.createAppOrder(DEVICE, 250);
  clock.advance(901_000);
  await orders.tick();
  assert.equal((await orders.getOrder(order.id))!.status, 'EXPIRED');
  const paid = await orders.recordAppPayment({ rzpOrderId, paymentId: 'pay_late', amountPaise: 300 });
  assert.equal(paid!.status, 'SENT');
});

test('gateway down while creating an app order: order closed, error returned', async () => {
  const { orders, db, gateway } = await makeService();
  gateway.failOrders = true;
  await assert.rejects(orders.createAppOrder(DEVICE, 250), { code: 'payment_gateway_error' });
  const { rows } = await db.query<{ status: string }>('SELECT status FROM orders');
  assert.equal(rows[0]!.status, 'EXPIRED');
});

test('refund calls are retried, then marked REFUND_FAILED; an operator can retry', async () => {
  const { orders, gateway, clock } = await makeService({ online: false });
  gateway.failRefunds = true;
  const order = await orders.recordQrPayment(qr(500, 500));
  assert.equal(order.status, 'REFUND_PENDING');
  for (let i = 0; i < 10; i++) {
    clock.advance(5 * 30_000);
    await orders.tick();
  }
  assert.equal((await orders.getOrder(order.id))!.status, 'REFUND_FAILED');

  gateway.failRefunds = false;
  const retried = await orders.refundManually(order.id);
  assert.equal(retried.status, 'REFUNDED');
  assert.equal(gateway.refunds.length, 1);
});

test('manual refund is refused for an order that is still in progress', async () => {
  const { orders } = await makeService();
  const order = await orders.recordQrPayment(qr(500, 500));
  await assert.rejects(orders.refundManually(order.id), { code: 'cannot_refund_in_this_state' });
});
