// Reads and checks all settings from the environment (.env in development).
// The server refuses to start when a required value is missing or malformed.
import { z } from 'zod';

const num = (def: number) => z.coerce.number().positive().default(def);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).optional(),

  DATABASE_URL: z.string().min(1),

  MQTT_URL: z.string().min(1),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  DEVICE_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).default('WD001'),

  // mock: no payment gateway; orders are paid through test endpoints (/api/orders/:id/mock-pay).
  // razorpay: real Razorpay (test or live keys), the RAZORPAY_* values below are required.
  PAYMENT_MODE: z.enum(['mock', 'razorpay']).default('mock'),
  // mock only: base URL the dummy QR on /sim/machine points phones at, e.g. http://192.168.1.20:3000.
  SIM_PUBLIC_URL: z.string().url().optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  QR_ID_250: z.string().optional(),
  QR_ID_500: z.string().optional(),
  QR_ID_1000: z.string().optional(),

  // Dashboard login. Leave both out for an open dashboard (no login; only failed refunds can be retried).
  ADMIN_USER: z.string().min(1).optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),

  CMD_TTL_SECONDS: num(45),
  ACK_GRACE_SECONDS: num(10),
  QUEUE_MAX_WAIT_SECONDS: num(180),
  APP_ORDER_TTL_SECONDS: num(900),
  PARTIAL_REFUND_THRESHOLD: z.coerce.number().min(0).max(1).default(0.5),
});

export type Env = z.infer<typeof schema>;

export type OrderTiming = {
  cmdTtlMs: number;
  ackGraceMs: number;
  queueMaxWaitMs: number;
  appOrderTtlMs: number;
  partialRefundThreshold: number;
};

/** How customers pay: simulated (no gateway) or real Razorpay. */
export type PaymentSettings =
  | { mode: 'mock' }
  | { mode: 'razorpay'; keyId: string; keySecret: string; webhookSecret: string };

export type Config = {
  env: Env;
  timing: OrderTiming;
  payments: PaymentSettings;
  /** Razorpay static QR code id -> volume in ml. */
  qrCodes: Map<string, number>;
};

export function timingFrom(env: Pick<Env,
  'CMD_TTL_SECONDS' | 'ACK_GRACE_SECONDS' | 'QUEUE_MAX_WAIT_SECONDS' | 'APP_ORDER_TTL_SECONDS' | 'PARTIAL_REFUND_THRESHOLD'>): OrderTiming {
  return {
    cmdTtlMs: env.CMD_TTL_SECONDS * 1000,
    ackGraceMs: env.ACK_GRACE_SECONDS * 1000,
    queueMaxWaitMs: env.QUEUE_MAX_WAIT_SECONDS * 1000,
    appOrderTtlMs: env.APP_ORDER_TTL_SECONDS * 1000,
    partialRefundThreshold: env.PARTIAL_REFUND_THRESHOLD,
  };
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const env = parsed.data;
  if (!env.ADMIN_USER !== !env.ADMIN_PASSWORD) {
    throw new Error('Invalid configuration:\n  ADMIN_USER and ADMIN_PASSWORD: set both (dashboard login) or neither (open dashboard)');
  }

  let payments: PaymentSettings = { mode: 'mock' };
  if (env.PAYMENT_MODE === 'razorpay') {
    const missing = (['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const).filter((k) => !env[k]);
    if (missing.length) throw new Error(`Invalid configuration:\n${missing.map((k) => `  ${k}: required when PAYMENT_MODE=razorpay`).join('\n')}`);
    payments = { mode: 'razorpay', keyId: env.RAZORPAY_KEY_ID!, keySecret: env.RAZORPAY_KEY_SECRET!, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET! };
  }

  const qrCodes = new Map<string, number>();
  if (env.QR_ID_250) qrCodes.set(env.QR_ID_250, 250);
  if (env.QR_ID_500) qrCodes.set(env.QR_ID_500, 500);
  if (env.QR_ID_1000) qrCodes.set(env.QR_ID_1000, 1000);
  return { env, timing: timingFrom(env), payments, qrCodes };
}
