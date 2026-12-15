// POST /webhooks/razorpay: checks the signature, handles each event once, and passes payments
// and refund results to the order service.
//
// Configure in Razorpay Dashboard > Webhooks with events:
//   qr_code.credited (machine QR payments), order.paid (app payments), refund.processed, refund.failed
import type { Request, Response } from 'express';
import type { Logger } from 'pino';
import type { Db } from '../db.js';
import type { OrderService } from '../orders/service.js';
import { verifyWebhookSignature } from './razorpay.js';

type Entity<T> = { entity?: T } | undefined;
type PaymentEntity = { id: string; amount: number; order_id?: string | null; status?: string };
type WebhookBody = {
  event?: string;
  payload?: {
    payment?: Entity<PaymentEntity>;
    order?: Entity<{ id: string }>;
    qr_code?: Entity<{ id: string }>;
    refund?: Entity<{ id: string; payment_id: string }>;
  };
};

export type WebhookDeps = {
  db: Db;
  orders: OrderService;
  webhookSecret: string;
  /** Razorpay static QR code id -> volume in ml. */
  qrCodes: Map<string, number>;
  deviceId: string;
  logger: Logger;
};

export function razorpayWebhook(deps: WebhookDeps) {
  return async (req: Request, res: Response) => {
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, req.get('x-razorpay-signature'), deps.webhookSecret)) {
      deps.logger.warn('webhook with a bad or missing signature rejected');
      res.status(400).json({ status: 'bad_signature' });
      return;
    }

    let body: WebhookBody;
    try {
      body = JSON.parse(raw.toString('utf8')) as WebhookBody;
    } catch {
      res.status(400).json({ status: 'bad_json' });
      return;
    }
    const event = body.event ?? 'unknown';
    const eventId = req.get('x-razorpay-event-id');

    // Each delivery is handled once. If handling throws, the record is removed so Razorpay's retry runs again.
    if (eventId) {
      const { rows } = await deps.db.query(
        'INSERT INTO webhook_events (id, event) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING id', [eventId, event]);
      if (!rows.length) {
        res.json({ status: 'duplicate' });
        return;
      }
    }

    try {
      await handle(deps, event, body);
      res.json({ status: 'ok' });
    } catch (err) {
      deps.logger.error({ err, event, eventId }, 'webhook handling failed');
      if (eventId) await deps.db.query('DELETE FROM webhook_events WHERE id = $1', [eventId]).catch(() => undefined);
      res.status(500).json({ status: 'error' });
    }
  };
}

async function handle(deps: WebhookDeps, event: string, body: WebhookBody): Promise<void> {
  const payment = body.payload?.payment?.entity;
  switch (event) {
    case 'qr_code.credited': {
      const qrId = body.payload?.qr_code?.entity?.id;
      const ml = qrId ? deps.qrCodes.get(qrId) : undefined;
      if (!payment || !qrId) throw new Error('qr_code.credited without payment or qr_code');
      if (!ml) {
        deps.logger.warn({ qrId, paymentId: payment.id }, 'payment to a QR code this server does not know; ignored');
        return;
      }
      await deps.orders.recordQrPayment({ deviceId: deps.deviceId, ml, paymentId: payment.id, amountPaise: payment.amount });
      return;
    }
    case 'order.paid': {
      const rzpOrderId = body.payload?.order?.entity?.id ?? payment?.order_id;
      if (!payment || !rzpOrderId) throw new Error('order.paid without payment or order');
      await deps.orders.recordAppPayment({ rzpOrderId, paymentId: payment.id, amountPaise: payment.amount });
      return;
    }
    case 'refund.processed':
    case 'refund.failed': {
      const refund = body.payload?.refund?.entity;
      if (!refund) throw new Error(`${event} without refund`);
      const input = { paymentId: refund.payment_id, refundId: refund.id };
      if (event === 'refund.failed') await deps.orders.onRefundFailed(input);
      else await deps.orders.onRefundProcessed(input);
      return;
    }
    default:
      deps.logger.info({ event }, 'webhook event not used; acknowledged');
  }
}
