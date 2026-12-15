// The order lifecycle (ARCHITECTURE.md §4): payments in, dispense commands out, machine results,
// timeouts and refunds. Every change runs through one Mutex, so a webhook, a machine message and
// the timeout sweep never race on the same order.
//
//  (app only) CREATED ──paid──► PAID ──dispatch──► SENT ──ack──► DISPENSING ──done──► DONE
//                 │               │                  │                │
//          TTL ▼ EXPIRED   offline/queue        no ack after     failed / no result
//                          timeout ▼            expiry ▼         in T_max ▼
//                               REFUND_PENDING ◄─────┴────────────────┘ (or PARTIAL: enough
//                                     │ gateway refund                    was dispensed, D3)
//                               REFUNDED / REFUND_FAILED
import { randomBytes } from 'node:crypto';
import type { Logger } from 'pino';
import { PRODUCTS, productFor } from '../catalog.js';
import type { OrderTiming } from '../config.js';
import type { Db, Queryable } from '../db.js';
import type { DeviceCommand, DeviceEvent, DeviceStatus } from '../devices/messages.js';
import { AppError } from '../errors.js';
import { Mutex } from '../mutex.js';

export type OrderStatus =
  | 'CREATED' | 'PAID' | 'SENT' | 'DISPENSING' | 'DONE' | 'PARTIAL'
  | 'REFUND_PENDING' | 'REFUNDED' | 'REFUND_FAILED' | 'EXPIRED';

export type OrderRow = {
  id: string;
  device_id: string;
  source: 'qr' | 'app';
  ml: number;
  amount_paise: number;
  status: OrderStatus;
  rzp_order_id: string | null;
  payment_id: string | null;
  dispensed_ml: number | null;
  fail_reason: string | null;
  refund_id: string | null;
  refund_amount_paise: number | null;
  refund_attempts: number;
  created_at: Date;
  paid_at: Date | null;
  sent_at: Date | null;
  expires_at: Date | null;
  acked_at: Date | null;
  finished_at: Date | null;
  updated_at: Date;
};

export type DeviceRow = {
  id: string;
  name: string;
  online: boolean;
  state: string | null;
  last_status: unknown;
  last_seen_at: Date | null;
};

/** What the order service needs from the payment gateway (Razorpay in production, a fake in tests). */
export interface PaymentGateway {
  createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<{ id: string }>;
  refund(input: { paymentId: string; amountPaise: number; notes: Record<string, string> }): Promise<{ id: string }>;
}

export type OrderServiceDeps = {
  db: Db;
  payments: PaymentGateway;
  /** Sends a command to a machine (MQTT in production). */
  publish: (deviceId: string, cmd: DeviceCommand) => Promise<void>;
  logger: Logger;
  timing: OrderTiming;
  now?: () => Date;
  newOrderId?: () => string;
};

const ACTIVE: OrderStatus[] = ['SENT', 'DISPENSING'];
const MAX_REFUND_ATTEMPTS = 5;
const REFUND_RETRY_MS = 30_000;

export class OrderService {
  private readonly mutex = new Mutex();
  private readonly db: Db;
  private readonly log: Logger;
  /** The service's clock (tests replace it). */
  readonly now: () => Date;
  private readonly newOrderId: () => string;

  constructor(private readonly deps: OrderServiceDeps) {
    this.db = deps.db;
    this.log = deps.logger;
    this.now = deps.now ?? (() => new Date());
    this.newOrderId = deps.newOrderId ?? (() => `o_${randomBytes(8).toString('hex')}`);
  }

  // ---------------------------------------------------------------- reads

  async ensureDevice(deviceId: string): Promise<void> {
    await this.db.query('INSERT INTO devices (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [deviceId]);
  }

  async getMachine(deviceId: string) {
    const device = await this.device(this.db, deviceId);
    if (!device) throw new AppError(404, 'unknown_machine');
    const { rows } = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM orders WHERE device_id = $1 AND status IN ('PAID', 'SENT', 'DISPENSING')`,
      [deviceId],
    );
    const waiting = rows[0]?.n ?? 0;
    return { deviceId, online: device.online, busy: waiting > 0, ordersWaiting: waiting };
  }

  async getOrder(id: string): Promise<OrderRow | null> {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async listOrders(limit = 100, status?: OrderStatus): Promise<OrderRow[]> {
    const { rows } = status
      ? await this.db.query<OrderRow>('SELECT * FROM orders WHERE status = $1 ORDER BY created_at DESC LIMIT $2', [status, limit])
      : await this.db.query<OrderRow>('SELECT * FROM orders ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows;
  }

  // ---------------------------------------------------------------- app orders

  /** Creates an unpaid app order and its Razorpay order. The app then opens checkout. */
  async createAppOrder(deviceId: string, ml: number): Promise<{ order: OrderRow; rzpOrderId: string }> {
    const product = productFor(ml);
    if (!product) throw new AppError(400, 'invalid_volume');
    const device = await this.device(this.db, deviceId);
    if (!device) throw new AppError(404, 'unknown_machine');
    if (!device.online) throw new AppError(409, 'machine_offline');

    const id = this.newOrderId();
    const now = this.now();
    await this.db.tx(async (q) => {
      await q.query(
        `INSERT INTO orders (id, device_id, source, ml, amount_paise, status, created_at, updated_at)
         VALUES ($1, $2, 'app', $3, $4, 'CREATED', $5, $5)`,
        [id, deviceId, product.ml, product.amountPaise, now],
      );
      await this.event(q, id, 'created', { source: 'app' }, now);
    });

    let rzpOrderId: string;
    try {
      ({ id: rzpOrderId } = await this.deps.payments.createOrder({
        amountPaise: product.amountPaise,
        receipt: id,
        notes: { orderId: id, deviceId, ml: String(product.ml) },
      }));
    } catch (err) {
      this.log.error({ err, orderId: id }, 'razorpay order creation failed');
      await this.mutex.run(() =>
        this.db.tx((q) => this.transition(q, id, ['CREATED'], 'EXPIRED', { fail_reason: 'GATEWAY_ERROR' }, 'gateway_error')),
      );
      throw new AppError(502, 'payment_gateway_error');
    }

    const order = await this.mutex.run(() =>
      this.db.tx(async (q) => {
        const { rows } = await q.query<OrderRow>(
          'UPDATE orders SET rzp_order_id = $2, updated_at = $3 WHERE id = $1 RETURNING *',
          [id, rzpOrderId, this.now()],
        );
        return rows[0]!;
      }),
    );
    return { order, rzpOrderId };
  }

  // ---------------------------------------------------------------- payments (from webhooks)

  /** A payment to one of the machine's static QR codes. Returns the order (existing one on a repeat). */
  recordQrPayment(input: { deviceId: string; ml: number; paymentId: string; amountPaise: number }): Promise<OrderRow> {
    return this.mutex.run(async () => {
      const product = productFor(input.ml);
      if (!product) throw new Error(`no product for ${input.ml} ml`);
      const now = this.now();
      const created = await this.db.tx(async (q) => {
        const { rows } = await q.query<OrderRow>(
          `INSERT INTO orders (id, device_id, source, ml, amount_paise, status, payment_id, created_at, paid_at, updated_at)
           VALUES ($1, $2, 'qr', $3, $4, 'PAID', $5, $6, $6, $6)
           ON CONFLICT (payment_id) DO NOTHING RETURNING *`,
          [this.newOrderId(), input.deviceId, product.ml, input.amountPaise, input.paymentId, now],
        );
        const row = rows[0];
        if (row) await this.event(q, row.id, 'paid', { source: 'qr', paymentId: input.paymentId, amountPaise: input.amountPaise }, now);
        return row;
      });
      if (!created) {
        this.log.info({ paymentId: input.paymentId }, 'repeat QR payment notification ignored');
        return (await this.orderByPayment(input.paymentId))!;
      }
      return this.afterPaid(created);
    });
  }

  /** The app's Razorpay order was paid. Returns null when the Razorpay order is not ours. */
  recordAppPayment(input: { rzpOrderId: string; paymentId: string; amountPaise: number }): Promise<OrderRow | null> {
    return this.mutex.run(async () => {
      const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE rzp_order_id = $1', [input.rzpOrderId]);
      const order = rows[0];
      if (!order) {
        this.log.error({ ...input }, 'payment for an unknown Razorpay order');
        return null;
      }
      if (order.payment_id) {
        this.log.info({ orderId: order.id }, 'repeat app payment notification ignored');
        return order;
      }
      // An order that expired unpaid can still be paid late: the customer has paid, so treat it as paid.
      const paid = await this.db.tx((q) =>
        this.transition(q, order.id, ['CREATED', 'EXPIRED'], 'PAID',
          { payment_id: input.paymentId, paid_at: this.now(), amount_paise: input.amountPaise },
          'paid', { source: 'app', paymentId: input.paymentId, amountPaise: input.amountPaise }),
      );
      if (!paid) return order;
      return this.afterPaid(paid);
    });
  }

  /** Razorpay reports a refund failed after it was accepted. */
  onRefundFailed(input: { paymentId: string; refundId: string }): Promise<void> {
    return this.mutex.run(async () => {
      const order = await this.orderByPayment(input.paymentId);
      if (!order) return;
      await this.db.tx((q) =>
        this.transition(q, order.id, ['REFUNDED', 'REFUND_PENDING'], 'REFUND_FAILED', {}, 'refund_failed', input),
      );
      this.log.error({ orderId: order.id, ...input }, 'REFUND FAILED: needs manual action');
    });
  }

  onRefundProcessed(input: { paymentId: string; refundId: string }): Promise<void> {
    return this.mutex.run(async () => {
      const order = await this.orderByPayment(input.paymentId);
      if (order) await this.event(this.db, order.id, 'refund_processed', input, this.now());
    });
  }

  /** Operator refund from the admin page (for a DONE or PARTIAL order, or to retry a failed refund). */
  refundManually(orderId: string): Promise<OrderRow> {
    return this.mutex.run(async () => {
      const order = await this.getOrder(orderId);
      if (!order) throw new AppError(404, 'unknown_order');
      if (!order.payment_id) throw new AppError(409, 'not_paid');
      const updated = await this.db.tx((q) =>
        this.transition(q, orderId, ['DONE', 'PARTIAL', 'REFUND_FAILED'], 'REFUND_PENDING',
          { refund_amount_paise: order.amount_paise, refund_id: null, refund_attempts: 0 },
          'manual_refund', { previous: order.status }),
      );
      if (!updated) throw new AppError(409, 'cannot_refund_in_this_state');
      await this.executeRefunds();
      return (await this.getOrder(orderId))!;
    });
  }

  // ---------------------------------------------------------------- machine messages

  onDeviceStatus(deviceId: string, status: DeviceStatus): Promise<void> {
    return this.mutex.run(async () => {
      const now = this.now();
      await this.db.query(
        `INSERT INTO devices (id, online, state, last_status, last_seen_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET online = $2, state = $3, last_status = $4, last_seen_at = $5`,
        [deviceId, status.online, status.state ?? null, JSON.stringify(status), now],
      );
      this.log.info({ deviceId, online: status.online, state: status.state }, 'machine status');
      if (!status.online) {
        await this.refundQueued(deviceId, 'MACHINE_OFFLINE');
      } else {
        await this.dispatch(deviceId);
      }
      await this.executeRefunds();
    });
  }

  onDeviceEvent(deviceId: string, evt: DeviceEvent): Promise<void> {
    return this.mutex.run(async () => {
      const now = this.now();
      await this.db.query('UPDATE devices SET last_seen_at = $2 WHERE id = $1', [deviceId, now]);
      if (evt.type === 'pong') return;

      const order = await this.getOrder(evt.orderId);
      if (!order || order.device_id !== deviceId) {
        this.log.warn({ deviceId, evt }, 'machine message for an unknown order');
        return;
      }
      await this.event(this.db, order.id, `device_${evt.type}`, evt, now);

      switch (evt.type) {
        case 'ack':
          await this.db.tx((q) => this.transition(q, order.id, ['SENT'], 'DISPENSING', { acked_at: now }, 'dispensing'));
          break;
        case 'done': {
          const done = await this.db.tx((q) =>
            this.transition(q, order.id, ACTIVE, 'DONE', { dispensed_ml: evt.ml, finished_at: now }, 'done'),
          );
          if (!done && order.status !== 'DONE') {
            this.log.warn({ orderId: order.id, status: order.status }, 'machine finished an order the server had already closed');
          }
          break;
        }
        case 'failed':
          if (evt.reason === 'DUPLICATE') break; // the machine already handled this order; its result came earlier
          if (evt.reason === 'BUSY') {
            await this.db.tx((q) =>
              this.transition(q, order.id, ['SENT'], 'PAID', { sent_at: null, expires_at: null }, 'requeued', { reason: 'BUSY' }),
            );
            break;
          }
          await this.db.tx((q) => this.finishFailed(q, order, ACTIVE, evt.reason, evt.ml));
          break;
      }
      await this.dispatch(deviceId);
      await this.executeRefunds();
    });
  }

  // ---------------------------------------------------------------- timeouts

  /** Periodic sweep: timeouts, queued orders, refund retries. Call every few seconds. */
  tick(): Promise<void> {
    return this.mutex.run(async () => {
      const now = this.now();
      const t = this.deps.timing;
      const before = (ms: number) => new Date(now.getTime() - ms);

      // Unpaid app orders.
      const stale = await this.db.query<OrderRow>(
        `SELECT * FROM orders WHERE status = 'CREATED' AND created_at < $1`, [before(t.appOrderTtlMs)]);
      for (const o of stale.rows) {
        await this.db.tx((q) => this.transition(q, o.id, ['CREATED'], 'EXPIRED', {}, 'expired_unpaid'));
      }

      // Sent but never accepted: the machine refuses it after expires_at, so refunding is safe.
      const unacked = await this.db.query<OrderRow>(
        `SELECT * FROM orders WHERE status = 'SENT' AND expires_at < $1`, [before(t.ackGraceMs)]);
      for (const o of unacked.rows) {
        await this.db.tx((q) => this.finishFailed(q, o, ['SENT'], 'NO_ACK', null));
      }

      // Accepted but no result in time. The amount dispensed is unknown, so the customer is refunded.
      for (const p of PRODUCTS) {
        const slow = await this.db.query<OrderRow>(
          `SELECT * FROM orders WHERE status = 'DISPENSING' AND ml = $1 AND acked_at < $2`, [p.ml, before(p.maxDispenseMs)]);
        for (const o of slow.rows) {
          await this.db.tx((q) => this.finishFailed(q, o, ['DISPENSING'], 'NO_RESULT', null));
        }
      }

      // Paid but waited too long behind other orders.
      const waited = await this.db.query<OrderRow>(
        `SELECT * FROM orders WHERE status = 'PAID' AND paid_at < $1`, [before(t.queueMaxWaitMs)]);
      for (const o of waited.rows) {
        await this.db.tx((q) => this.startRefund(q, o, ['PAID'], 'QUEUE_TIMEOUT'));
      }

      // Paid orders for machines that are offline; then send the next order to each free machine.
      const devices = await this.db.query<{ device_id: string; online: boolean }>(
        `SELECT DISTINCT o.device_id, d.online FROM orders o JOIN devices d ON d.id = o.device_id WHERE o.status = 'PAID'`);
      for (const d of devices.rows) {
        if (!d.online) await this.refundQueued(d.device_id, 'MACHINE_OFFLINE');
        else await this.dispatch(d.device_id);
      }

      await this.executeRefunds();
    });
  }

  // ---------------------------------------------------------------- internals

  private async afterPaid(order: OrderRow): Promise<OrderRow> {
    const product = productFor(order.ml)!;
    const device = await this.device(this.db, order.device_id);
    if (order.amount_paise !== product.amountPaise) {
      this.log.error({ orderId: order.id, paid: order.amount_paise, price: product.amountPaise }, 'amount does not match price');
      await this.db.tx((q) => this.startRefund(q, order, ['PAID'], 'AMOUNT_MISMATCH'));
    } else if (!device?.online) {
      await this.db.tx((q) => this.startRefund(q, order, ['PAID'], 'MACHINE_OFFLINE'));
    } else {
      await this.dispatch(order.device_id);
    }
    await this.executeRefunds();
    return (await this.getOrder(order.id))!;
  }

  /** Sends the oldest paid order to the machine if it is online and not already dispensing. */
  private async dispatch(deviceId: string): Promise<void> {
    const device = await this.device(this.db, deviceId);
    if (!device?.online) return;
    const active = await this.db.query(
      `SELECT 1 FROM orders WHERE device_id = $1 AND status IN ('SENT', 'DISPENSING') LIMIT 1`, [deviceId]);
    if (active.rows.length) return;
    const { rows } = await this.db.query<OrderRow>(
      `SELECT * FROM orders WHERE device_id = $1 AND status = 'PAID' ORDER BY paid_at, created_at LIMIT 1`, [deviceId]);
    const next = rows[0];
    if (!next) return;

    const now = this.now();
    const expiresAt = new Date(now.getTime() + this.deps.timing.cmdTtlMs);
    const sent = await this.db.tx((q) =>
      this.transition(q, next.id, ['PAID'], 'SENT', { sent_at: now, expires_at: expiresAt }, 'sent'));
    if (!sent) return;
    try {
      await this.deps.publish(deviceId, {
        type: 'dispense',
        orderId: sent.id,
        ml: sent.ml,
        source: sent.source,
        expiresAt: Math.floor(expiresAt.getTime() / 1000),
      });
    } catch (err) {
      // Not fatal: if the machine never acknowledges, the timeout sweep refunds the order.
      this.log.error({ err, orderId: sent.id }, 'could not publish dispense command');
    }
  }

  private async refundQueued(deviceId: string, reason: string): Promise<void> {
    const { rows } = await this.db.query<OrderRow>(
      `SELECT * FROM orders WHERE device_id = $1 AND status = 'PAID'`, [deviceId]);
    for (const o of rows) {
      await this.db.tx((q) => this.startRefund(q, o, ['PAID'], reason));
    }
  }

  /** A dispense that did not complete. Decision D3: refund in full unless enough water came out. */
  private async finishFailed(q: Queryable, order: OrderRow, from: OrderStatus[], reason: string, dispensedMl: number | null) {
    const now = this.now();
    const enough = dispensedMl !== null && dispensedMl >= this.deps.timing.partialRefundThreshold * order.ml;
    if (enough) {
      return this.transition(q, order.id, from, 'PARTIAL',
        { fail_reason: reason, dispensed_ml: dispensedMl, finished_at: now }, 'partial', { reason, dispensedMl });
    }
    return this.transition(q, order.id, from, 'REFUND_PENDING',
      { fail_reason: reason, dispensed_ml: dispensedMl, finished_at: now, refund_amount_paise: order.amount_paise },
      'refund_pending', { reason, dispensedMl });
  }

  private startRefund(q: Queryable, order: OrderRow, from: OrderStatus[], reason: string) {
    return this.transition(q, order.id, from, 'REFUND_PENDING',
      { fail_reason: reason, finished_at: this.now(), refund_amount_paise: order.amount_paise },
      'refund_pending', { reason });
  }

  /** Asks the gateway to refund every REFUND_PENDING order; failed calls are retried later. */
  private async executeRefunds(): Promise<void> {
    const now = this.now();
    const { rows } = await this.db.query<OrderRow>(
      `SELECT * FROM orders WHERE status = 'REFUND_PENDING' AND refund_id IS NULL ORDER BY updated_at`);
    for (const o of rows) {
      if (o.refund_attempts > 0 && now.getTime() - o.updated_at.getTime() < o.refund_attempts * REFUND_RETRY_MS) continue;
      try {
        const refund = await this.deps.payments.refund({
          paymentId: o.payment_id!,
          amountPaise: o.refund_amount_paise ?? o.amount_paise,
          notes: { orderId: o.id, reason: o.fail_reason ?? '' },
        });
        await this.db.tx((q) =>
          this.transition(q, o.id, ['REFUND_PENDING'], 'REFUNDED', { refund_id: refund.id }, 'refunded', { refundId: refund.id }));
        this.log.info({ orderId: o.id, refundId: refund.id }, 'refund issued');
      } catch (err) {
        const attempts = o.refund_attempts + 1;
        this.log.error({ err, orderId: o.id, attempts }, 'refund call failed');
        await this.db.tx(async (q) => {
          if (attempts >= MAX_REFUND_ATTEMPTS) {
            await this.transition(q, o.id, ['REFUND_PENDING'], 'REFUND_FAILED', { refund_attempts: attempts },
              'refund_failed', { error: String(err) });
          } else {
            await q.query('UPDATE orders SET refund_attempts = $2, updated_at = $3 WHERE id = $1', [o.id, attempts, this.now()]);
            await this.event(q, o.id, 'refund_retry', { attempts, error: String(err) }, this.now());
          }
        });
      }
    }
  }

  /** Moves an order to `to` only if it is currently in one of `from`. Returns null if it was not. */
  private async transition(
    q: Queryable, id: string, from: OrderStatus[], to: OrderStatus,
    set: Record<string, unknown>, kind: string, detail?: unknown,
  ): Promise<OrderRow | null> {
    const now = this.now();
    const cols = Object.keys(set);
    const params: unknown[] = [id, to, now, ...cols.map((c) => set[c]), ...from];
    const assignments = cols.map((c, i) => `${c} = $${i + 4}`);
    const fromList = from.map((_, i) => `$${cols.length + 4 + i}`).join(', ');
    const { rows } = await q.query<OrderRow>(
      `UPDATE orders SET status = $2, updated_at = $3${assignments.map((a) => `, ${a}`).join('')}
       WHERE id = $1 AND status IN (${fromList}) RETURNING *`,
      params,
    );
    const row = rows[0] ?? null;
    if (row) await this.event(q, id, kind, detail ?? null, now);
    return row;
  }

  private async event(q: Queryable, orderId: string, kind: string, detail: unknown, at: Date) {
    await q.query('INSERT INTO order_events (order_id, kind, detail, at) VALUES ($1, $2, $3, $4)',
      [orderId, kind, detail === null || detail === undefined ? null : JSON.stringify(detail), at]);
  }

  private async device(q: Queryable, id: string): Promise<DeviceRow | null> {
    const { rows } = await q.query<DeviceRow>('SELECT * FROM devices WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  private async orderByPayment(paymentId: string): Promise<OrderRow | null> {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE payment_id = $1', [paymentId]);
    return rows[0] ?? null;
  }
}

/** The order as the phone app sees it. */
export function publicOrder(o: OrderRow) {
  const customerStatus: Record<OrderStatus, string> = {
    CREATED: 'awaiting_payment',
    PAID: 'queued',
    SENT: 'dispensing',
    DISPENSING: 'dispensing',
    DONE: 'done',
    PARTIAL: 'partial',
    REFUND_PENDING: 'refunding',
    REFUNDED: 'refunded',
    REFUND_FAILED: 'refund_issue',
    EXPIRED: 'expired',
  };
  return {
    orderId: o.id,
    deviceId: o.device_id,
    ml: o.ml,
    amountPaise: o.amount_paise,
    status: customerStatus[o.status],
    dispensedMl: o.dispensed_ml,
    failReason: o.fail_reason,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    finishedAt: o.finished_at,
  };
}
