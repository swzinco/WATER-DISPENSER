// The HTTP API: phone app endpoints, the Razorpay webhook (or, in mock mode, simulated payments)
// and the owners' dashboard.
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import { z } from 'zod';
import { PRODUCTS, productFor } from '../catalog.js';
import type { PaymentSettings } from '../config.js';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';
import { publicOrder, type OrderService } from '../orders/service.js';
import { mockPaymentId } from '../payments/mock.js';
import { razorpayWebhook } from '../payments/webhook.js';
import { dashboardRouter } from './dashboard.js';
import { simRouter } from './sim.js';

export type AppDeps = {
  db: Db;
  orders: OrderService;
  logger: Logger;
  deviceId: string;
  payments: PaymentSettings;
  qrCodes: Map<string, number>;
  /** Dashboard login (basic auth). Leave out for an open dashboard (no login, decided for now). */
  admin?: { user: string; password: string };
  trustProxy?: number;
  /** Requests per minute per IP for order creation (tests raise it). */
  orderRateLimit?: number;
  /** Mock mode: base URL the dummy QR points phones at (default: the URL the machine page was opened with). */
  simPublicUrl?: string;
  /** For tests: the current time (the dashboard's "today"). */
  now?: () => Date;
};

const createOrderBody = z.object({
  ml: z.union([z.literal(250), z.literal(500), z.literal(1000)]),
  deviceId: z.string().optional(),
});

export function createApp(deps: AppDeps) {
  const app = express();
  if (deps.trustProxy !== undefined) app.set('trust proxy', deps.trustProxy);
  app.use(helmet());
  app.use(pinoHttp({ logger: deps.logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  const pay = deps.payments;

  // The webhook needs the exact bytes Razorpay signed, so it gets the raw body (before the JSON parser).
  if (pay.mode === 'razorpay') {
    app.post(
      '/webhooks/razorpay',
      express.raw({ type: '*/*', limit: '256kb' }),
      razorpayWebhook({ db: deps.db, orders: deps.orders, webhookSecret: pay.webhookSecret,
        qrCodes: deps.qrCodes, deviceId: deps.deviceId, logger: deps.logger }),
    );
  }

  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/ready', async (_req, res) => {
    try {
      await deps.db.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // ---- Phone app API
  const api = express.Router();

  api.get('/machine', async (req, res) => {
    const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : deps.deviceId;
    const m = await deps.orders.getMachine(deviceId);
    res.json({ ...m, paymentMode: pay.mode, products: PRODUCTS.map((p) => ({ ml: p.ml, amountPaise: p.amountPaise })) });
  });

  api.post(
    '/orders',
    rateLimit({ windowMs: 60_000, limit: deps.orderRateLimit ?? 10, standardHeaders: true, legacyHeaders: false,
      message: { status: 'too_many_requests' } }),
    async (req, res) => {
      const body = createOrderBody.safeParse(req.body);
      if (!body.success) throw new AppError(400, 'invalid_request');
      const deviceId = body.data.deviceId ?? deps.deviceId;
      const { order, rzpOrderId } = await deps.orders.createAppOrder(deviceId, body.data.ml);
      res.status(201).json({
        order: publicOrder(order),
        payment:
          pay.mode === 'razorpay'
            ? { mode: 'razorpay', keyId: pay.keyId, orderId: rzpOrderId, amount: order.amount_paise, currency: 'INR' }
            : { mode: 'mock', amount: order.amount_paise, currency: 'INR' },
      });
    },
  );

  api.get('/orders/:id', async (req, res) => {
    const order = await deps.orders.getOrder(req.params.id);
    if (!order) throw new AppError(404, 'unknown_order');
    res.json(publicOrder(order));
  });

  // Simulated payments: only exist in mock mode (404 otherwise).
  if (pay.mode === 'mock') {
    // The app's "Pay" button on its test payment screen.
    api.post('/orders/:id/mock-pay', async (req, res) => {
      const order = await deps.orders.getOrder(req.params.id);
      if (!order) throw new AppError(404, 'unknown_order');
      if (order.source !== 'app' || !order.rzp_order_id) throw new AppError(409, 'not_an_app_order');
      const paid = await deps.orders.recordAppPayment({
        rzpOrderId: order.rzp_order_id, paymentId: mockPaymentId(), amountPaise: order.amount_paise,
      });
      res.json(publicOrder(paid ?? order));
    });

    // Someone pays the machine's QR code for this volume (for testing the machine without Razorpay).
    api.post('/mock/qr-payment', async (req, res) => {
      const product = productFor(Number(req.body?.ml));
      if (!product) throw new AppError(400, 'invalid_volume');
      const deviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId : deps.deviceId;
      await deps.orders.getMachine(deviceId); // 404 unknown_machine
      const order = await deps.orders.recordQrPayment({
        deviceId, ml: product.ml, paymentId: mockPaymentId(), amountPaise: product.amountPaise,
      });
      res.status(201).json(publicOrder(order));
    });
  }

  app.use('/api', api);

  // Simulated machine screen and UPI payment pages (mock mode only).
  if (pay.mode === 'mock') app.use('/sim', simRouter({ orders: deps.orders, deviceId: deps.deviceId, publicUrl: deps.simPublicUrl }));

  // ---- Owners' dashboard. /admin is its old address; / opens it too.
  app.use('/dashboard', dashboardRouter({ db: deps.db, orders: deps.orders, deviceId: deps.deviceId, login: deps.admin, now: deps.now }));
  app.get(['/', '/admin'], (_req, res) => res.redirect(302, '/dashboard'));

  app.use((_req, res) => {
    res.status(404).json({ status: 'not_found' });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.httpStatus).json({ status: err.code });
      return;
    }
    req.log.error({ err }, 'request failed');
    res.status(500).json({ status: 'server_error' });
  });

  return app;
}
