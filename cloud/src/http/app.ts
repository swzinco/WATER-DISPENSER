// The HTTP API: phone app endpoints, the Razorpay webhook (or, in mock mode, simulated payments)
// and the admin page.
import { timingSafeEqual } from 'node:crypto';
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
import { publicOrder, type OrderService, type OrderStatus } from '../orders/service.js';
import { mockPaymentId } from '../payments/mock.js';
import { razorpayWebhook } from '../payments/webhook.js';
import { adminPage } from './adminPage.js';
import { simRouter } from './sim.js';

export type AppDeps = {
  db: Db;
  orders: OrderService;
  logger: Logger;
  deviceId: string;
  payments: PaymentSettings;
  qrCodes: Map<string, number>;
  admin: { user: string; password: string };
  trustProxy?: number;
  /** Requests per minute per IP for order creation (tests raise it). */
  orderRateLimit?: number;
  /** Mock mode: base URL the dummy QR points phones at (default: the URL the machine page was opened with). */
  simPublicUrl?: string;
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

  // ---- Admin (HTTP basic auth)
  const admin = express.Router();
  admin.use(basicAuth(deps.admin.user, deps.admin.password));
  admin.get('/', async (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status ? (req.query.status as OrderStatus) : undefined;
    const [orders, machine] = await Promise.all([deps.orders.listOrders(200, status), deps.orders.getMachine(deps.deviceId)]);
    res.type('html').send(adminPage(orders, machine, status));
  });
  admin.get('/orders', async (req, res) => {
    const status = typeof req.query.status === 'string' ? (req.query.status as OrderStatus) : undefined;
    res.json(await deps.orders.listOrders(200, status));
  });
  admin.post('/orders/:id/refund', express.urlencoded({ extended: false }), async (req, res) => {
    const order = await deps.orders.refundManually(req.params.id as string);
    if (req.accepts(['json', 'html']) === 'html') res.redirect(303, '/admin');
    else res.json(order);
  });
  app.use('/admin', admin);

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

function basicAuth(user: string, password: string) {
  const expected = Buffer.from(`${user}:${password}`);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.get('authorization') ?? '';
    const given = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64') : Buffer.alloc(0);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
    res.set('WWW-Authenticate', 'Basic realm="water-admin"').status(401).json({ status: 'unauthorized' });
  };
}
