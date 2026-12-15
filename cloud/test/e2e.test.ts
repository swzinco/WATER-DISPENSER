// End to end over a real MQTT broker: webhook -> server -> MQTT -> simulated machine -> server.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Aedes } from 'aedes';
import { connectBridge } from '../src/devices/bridge.js';
import { createApp } from '../src/http/app.js';
import { OrderService } from '../src/orders/service.js';
import { startSimulator } from '../scripts/lib/simulator.js';
import { DEVICE, FakeGateway, logger, makeDb, timing } from './helpers.js';

const SECRET = 'whsec_e2e';

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('QR payment is dispensed by the machine over MQTT; machine offline means refund', async (t) => {
  // Broker
  const broker = await Aedes.createBroker();
  const brokerServer = createServer(broker.handle);
  await new Promise<void>((r) => brokerServer.listen(0, r));
  const url = `mqtt://127.0.0.1:${(brokerServer.address() as AddressInfo).port}`;

  // Server
  const db = await makeDb();
  const gateway = new FakeGateway();
  let bridge: ReturnType<typeof connectBridge> | undefined;
  const orders = new OrderService({ db, payments: gateway, publish: (d, c) => bridge!.publish(d, c), logger, timing });
  await orders.ensureDevice(DEVICE);
  bridge = connectBridge({ url, deviceIds: [DEVICE], orders, logger });
  await new Promise((r) => bridge!.client.once('connect', r));
  await new Promise((r) => setTimeout(r, 200)); // let the subscription settle
  const app = createApp({
    db, orders, logger, deviceId: DEVICE, payments: { mode: 'razorpay', keyId: 'k', keySecret: 'k', webhookSecret: SECRET },
    qrCodes: new Map([['qr_500', 500]]), admin: { user: 'a', password: 'aaaaaaaaaaaa' },
  });
  const http = app.listen(0);
  await new Promise((r) => http.once('listening', r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  // Machine
  const sim = await startSimulator({ url, deviceId: DEVICE, msPer100ml: 20 });

  t.after(async () => {
    await new Promise((r) => http.close(r));
    await bridge!.close();
    await new Promise<void>((r) => broker.close(() => r()));
    brokerServer.close();
    await db.close();
  });

  await waitFor(async () => ((await orders.getMachine(DEVICE)).online ? true : undefined));

  const pay = async (paymentId: string, eventId: string) => {
    const raw = JSON.stringify({
      event: 'qr_code.credited',
      payload: { payment: { entity: { id: paymentId, amount: 500 } }, qr_code: { entity: { id: 'qr_500' } } },
    });
    const res = await fetch(`${base}/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Razorpay-Event-Id': eventId,
        'X-Razorpay-Signature': createHmac('sha256', SECRET).update(raw).digest('hex'),
      },
      body: raw,
    });
    assert.equal(res.status, 200);
  };

  await pay('pay_e2e_1', 'evt_e2e_1');
  const done = await waitFor(async () => {
    const [o] = await orders.listOrders(1);
    return o?.status === 'DONE' ? o : undefined;
  });
  assert.equal(done.dispensed_ml, 500);
  assert.equal(sim.received.length, 1);

  // Machine powers off (sends offline status), then someone pays: refunded, nothing sent.
  await sim.close();
  await waitFor(async () => ((await orders.getMachine(DEVICE)).online ? undefined : true));
  await pay('pay_e2e_2', 'evt_e2e_2');
  const [last] = await orders.listOrders(1);
  assert.equal(last!.status, 'REFUNDED');
  assert.equal(last!.fail_reason, 'MACHINE_OFFLINE');
  assert.equal(gateway.refunds.length, 1);
});
