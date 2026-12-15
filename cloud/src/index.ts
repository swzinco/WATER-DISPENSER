// Starts the server: database, MQTT bridge, order service, HTTP API and the timeout sweep.
import 'dotenv/config';
import { pino } from 'pino';
import { loadConfig } from './config.js';
import { createPgDb } from './db.js';
import { connectBridge, type DeviceBridge } from './devices/bridge.js';
import { createApp } from './http/app.js';
import { OrderService } from './orders/service.js';
import { MockGateway } from './payments/mock.js';
import { Razorpay } from './payments/razorpay.js';

const TICK_MS = 2000;

async function main() {
  const config = loadConfig();
  const { env } = config;
  const logger = pino({ level: env.LOG_LEVEL });
  const pay = config.payments;
  if (pay.mode === 'mock') {
    logger.warn('PAYMENT_MODE=mock: payments are SIMULATED. Anyone can "pay" through /api/orders/:id/mock-pay. Not for real customers.');
  } else if (config.qrCodes.size < 3) {
    logger.warn('not all QR_ID_* are set: machine QR payments for missing volumes are ignored');
  }

  const db = createPgDb(env.DATABASE_URL);
  const gateway = pay.mode === 'razorpay' ? new Razorpay(pay.keyId, pay.keySecret) : new MockGateway();

  // The bridge and the order service need each other; the service publishes through this holder.
  let bridge: DeviceBridge | undefined;
  const orders = new OrderService({
    db,
    payments: gateway,
    publish: (deviceId, cmd) => {
      if (!bridge) return Promise.reject(new Error('MQTT bridge not ready'));
      return bridge.publish(deviceId, cmd);
    },
    logger,
    timing: config.timing,
  });
  await orders.ensureDevice(env.DEVICE_ID);

  bridge = connectBridge({
    url: env.MQTT_URL,
    username: env.MQTT_USERNAME,
    password: env.MQTT_PASSWORD,
    deviceIds: [env.DEVICE_ID],
    orders,
    logger,
  });

  const app = createApp({
    db,
    orders,
    logger,
    deviceId: env.DEVICE_ID,
    payments: pay,
    qrCodes: config.qrCodes,
    admin: env.ADMIN_USER && env.ADMIN_PASSWORD ? { user: env.ADMIN_USER, password: env.ADMIN_PASSWORD } : undefined,
    trustProxy: env.TRUST_PROXY,
    simPublicUrl: env.SIM_PUBLIC_URL,
  });
  if (!env.ADMIN_USER) logger.warn('dashboard has no login (ADMIN_USER / ADMIN_PASSWORD not set): anyone who can reach /dashboard can see it');
  const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'water cloud listening'));

  const timer = setInterval(() => {
    orders.tick().catch((err) => logger.error({ err }, 'timeout sweep failed'));
  }, TICK_MS);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    clearInterval(timer);
    server.close();
    await bridge?.close().catch(() => undefined);
    await db.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
