// npm run demo: the whole server with no PostgreSQL, no Razorpay account and no machine.
// For trying the phone app. Nothing is saved: data is lost when it stops.
//
//   API           http://localhost:3000
//   Dashboard     http://localhost:3000/dashboard   (no login; set DEMO_ADMIN_PASSWORD for a login as user 'demo')
//   Machine screen http://localhost:3000/sim/machine   simulated DWIN screen with a dummy QR per volume;
//                 scan it with a phone camera to open the test UPI payment page (SIM_PUBLIC_URL to change the address)
//   MQTT broker   mqtt://127.0.0.1:1883        built in, with a simulated machine WD001 connected
//                 DEMO_MQTT_URL (+ DEMO_MQTT_USERNAME / DEMO_MQTT_PASSWORD): use that broker instead, e.g. the
//                 droplet's Mosquitto, so a real machine can connect. DEMO_SIM=off: no simulated machine at start
//                 (POST /power/on still starts it; never run it while the real machine with the same ID is online).
//   Demo control  http://localhost:3001
//     POST /pay           pays the newest unpaid app order (stands in for Razorpay's webhook)
//     POST /qr/<ml>       a payment to the machine's QR code (250, 500 or 1000)
//     POST /mode/<mode>   machine behaviour: ok, fail, partial, noack, busy
//     POST /power/off     power cut: the machine drops off MQTT (last will -> offline)
//     POST /power/on      the machine comes back online
//
// Payments are simulated (mock mode): the app shows its own test payment screen with a Pay button.
import { createServer } from 'node:net';
import { Aedes } from 'aedes';
import express from 'express';
import { pino } from 'pino';
import { connectBridge } from '../src/devices/bridge.js';
import { createApp } from '../src/http/app.js';
import { OrderService, type OrderRow } from '../src/orders/service.js';
import { FakeGateway, makeDb, timing } from '../test/helpers.js';
import { startSimulator, type SimMode } from './lib/simulator.js';

const DEVICE = 'WD001';
// Ports can be moved (e.g. to run a second copy): DEMO_API_PORT, DEMO_CONTROL_PORT, DEMO_MQTT_PORT.
const API_PORT = Number(process.env.DEMO_API_PORT) || 3000;
const CONTROL_PORT = Number(process.env.DEMO_CONTROL_PORT) || 3001;
const MQTT_PORT = Number(process.env.DEMO_MQTT_PORT) || 1883;
// Dashboard login: none unless DEMO_ADMIN_PASSWORD is set (no login decided for now, 2026-12-15).
const ADMIN_PASSWORD = process.env.DEMO_ADMIN_PASSWORD;
const logger = pino({ level: 'info', transport: undefined });

const EXTERNAL_MQTT = process.env.DEMO_MQTT_URL;
const mqttLogin = { username: process.env.DEMO_MQTT_USERNAME || undefined, password: process.env.DEMO_MQTT_PASSWORD || undefined };
let url: string;
if (EXTERNAL_MQTT) {
  url = EXTERNAL_MQTT;
  logger.info(`MQTT broker ${url} (as ${mqttLogin.username ?? 'anonymous'})`);
} else {
  const broker = await Aedes.createBroker();
  await new Promise<void>((r) => createServer(broker.handle).listen(MQTT_PORT, r));
  url = `mqtt://127.0.0.1:${MQTT_PORT}`;
}

const db = await makeDb();
const gateway = new FakeGateway();
let bridge: ReturnType<typeof connectBridge> | undefined;
const orders = new OrderService({ db, payments: gateway, publish: (d, c) => bridge!.publish(d, c), logger, timing });
await orders.ensureDevice(DEVICE);
bridge = connectBridge({ url, ...mqttLogin, deviceIds: [DEVICE], orders, logger });

createApp({
  db, orders, logger, deviceId: DEVICE, payments: { mode: 'mock' },
  qrCodes: new Map(), admin: ADMIN_PASSWORD ? { user: 'demo', password: ADMIN_PASSWORD } : undefined,
  simPublicUrl: process.env.SIM_PUBLIC_URL || undefined,
}).listen(API_PORT, () => logger.info(`API on http://localhost:${API_PORT}, dashboard on http://localhost:${API_PORT}/dashboard (${ADMIN_PASSWORD ? 'login: demo' : 'no login'}), machine screen on http://localhost:${API_PORT}/sim/machine`));

// A slow-ish machine so the Dispensing screen is visible: 100 ml per second.
// On an external broker it logs in as the server (its topic rules allow every machine).
const startSim = () => startSimulator({ url, ...mqttLogin, deviceId: DEVICE, msPer100ml: 1000, log: (l) => logger.info(`[machine] ${l}`) });
const simAtStart = (process.env.DEMO_SIM ?? 'on') !== 'off';
let sim: Awaited<ReturnType<typeof startSim>> | undefined = simAtStart ? await startSim() : undefined;
if (!simAtStart) logger.info(`no simulated machine (DEMO_SIM=off): waiting for the real ${DEVICE}`);
setInterval(() => orders.tick().catch((err) => logger.error({ err }, 'tick failed')), 2000);

let n = 0;
const control = express();
control.post('/pay', async (_req, res) => {
  const { rows } = await db.query<OrderRow>(
    `SELECT * FROM orders WHERE source = 'app' AND status IN ('CREATED', 'EXPIRED') ORDER BY created_at DESC LIMIT 1`);
  const o = rows[0];
  if (!o?.rzp_order_id) return void res.status(404).json({ status: 'no_unpaid_app_order' });
  const paid = await orders.recordAppPayment({ rzpOrderId: o.rzp_order_id, paymentId: `pay_demo${++n}`, amountPaise: o.amount_paise });
  res.json({ orderId: paid?.id, status: paid?.status });
});
control.post('/qr/:ml', async (req, res) => {
  const ml = Number(req.params.ml);
  const price = { 250: 300, 500: 500, 1000: 1000 }[ml];
  if (!price) return void res.status(400).json({ status: 'invalid_volume' });
  const o = await orders.recordQrPayment({ deviceId: DEVICE, ml, paymentId: `pay_demo${++n}`, amountPaise: price });
  res.json({ orderId: o.id, status: o.status });
});
control.post('/mode/:mode', (req, res) => {
  if (!sim) return void res.status(409).json({ status: 'machine_off' });
  sim.setMode(req.params.mode as SimMode);
  res.json({ mode: req.params.mode });
});
control.post('/power/off', (_req, res) => {
  sim?.kill();
  sim = undefined;
  res.json({ power: 'off' });
});
control.post('/power/on', async (_req, res) => {
  sim ??= await startSim();
  res.json({ power: 'on' });
});
control.listen(CONTROL_PORT, () => logger.info(`demo control on http://localhost:${CONTROL_PORT} (POST /pay, /qr/<ml>, /mode/<mode>, /power/off, /power/on)`));
