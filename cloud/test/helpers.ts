// Shared test setup: a fresh PostgreSQL (PGlite) with the real migrations, a fake Razorpay,
// a controllable clock, and a ready OrderService.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pino } from 'pino';
import { timingFrom } from '../src/config.js';
import type { Db, Queryable, Row } from '../src/db.js';
import type { DeviceCommand } from '../src/devices/messages.js';
import { OrderService, type PaymentGateway } from '../src/orders/service.js';

export const DEVICE = 'WD001';
export const logger = pino({ level: 'silent' });
export const timing = timingFrom({
  CMD_TTL_SECONDS: 45, ACK_GRACE_SECONDS: 10, QUEUE_MAX_WAIT_SECONDS: 180, APP_ORDER_TTL_SECONDS: 900, PARTIAL_REFUND_THRESHOLD: 0.5,
});

export async function makeDb(): Promise<Db> {
  const pg = new PGlite();
  const dir = join(import.meta.dirname, '..', 'migrations');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8');
    const up = sql.split('-- Down Migration')[0]!.replace('-- Up Migration', '');
    await pg.exec(up);
  }
  const wrap = (q: { query: PGlite['query'] }): Queryable => ({
    query: async <T extends Row>(text: string, params?: unknown[]) => {
      const r = await q.query<T>(text, params as unknown[]);
      return { rows: r.rows };
    },
  });
  return {
    ...wrap(pg),
    tx: (fn) => pg.transaction((t) => fn(wrap(t))),
    close: () => pg.close(),
  };
}

export class FakeGateway implements PaymentGateway {
  orders: { amountPaise: number; receipt: string }[] = [];
  refunds: { paymentId: string; amountPaise: number }[] = [];
  failRefunds = false;
  failOrders = false;
  private n = 0;

  async createOrder(input: { amountPaise: number; receipt: string }) {
    if (this.failOrders) throw new Error('gateway down');
    this.orders.push(input);
    return { id: `order_test${++this.n}` };
  }
  async refund(input: { paymentId: string; amountPaise: number }) {
    if (this.failRefunds) throw new Error('gateway down');
    this.refunds.push(input);
    return { id: `rfnd_test${++this.n}` };
  }
}

export class Clock {
  t = new Date('2026-12-15T10:00:00Z').getTime();
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t += ms;
  }
}

export async function makeService(opts: { online?: boolean; timing?: Partial<typeof timing> } = {}) {
  const db = await makeDb();
  const gateway = new FakeGateway();
  const clock = new Clock();
  const sent: { deviceId: string; cmd: DeviceCommand }[] = [];
  const orders = new OrderService({
    db,
    payments: gateway,
    publish: async (deviceId, cmd) => {
      sent.push({ deviceId, cmd });
    },
    logger,
    timing: { ...timing, ...opts.timing },
    now: clock.now,
  });
  await orders.ensureDevice(DEVICE);
  if (opts.online ?? true) await orders.onDeviceStatus(DEVICE, { online: true, state: 'IDLE' });
  return { db, gateway, clock, sent, orders };
}
