// Minimal Razorpay REST client (https://razorpay.com/docs/api/): orders, refunds, static QR codes,
// and webhook signature checks. Uses fetch with HTTP basic auth (key id + key secret).
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentGateway } from '../orders/service.js';

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 15_000;

export class RazorpayError extends Error {
  constructor(readonly httpStatus: number, readonly body: unknown) {
    super(`Razorpay HTTP ${httpStatus}: ${JSON.stringify(body)}`);
  }
}

export class Razorpay implements PaymentGateway {
  private readonly auth: string;

  constructor(readonly keyId: string, keySecret: string) {
    this.auth = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: this.auth, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) throw new RazorpayError(res.status, json);
    return json as T;
  }

  async createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }) {
    const o = await this.call<{ id: string }>('POST', '/orders', {
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      notes: input.notes,
    });
    return { id: o.id };
  }

  async refund(input: { paymentId: string; amountPaise: number; notes: Record<string, string> }) {
    const r = await this.call<{ id: string }>('POST', `/payments/${encodeURIComponent(input.paymentId)}/refund`, {
      amount: input.amountPaise,
      speed: 'normal',
      notes: input.notes,
    });
    return { id: r.id };
  }

  /** A reusable UPI QR code that only accepts exactly `amountPaise`. */
  createStaticQr(input: { name: string; amountPaise: number; description: string; notes: Record<string, string> }) {
    return this.call<{ id: string; image_url: string; payment_amount: number; status: string }>('POST', '/payments/qr_codes', {
      type: 'upi_qr',
      name: input.name,
      usage: 'multiple_use',
      fixed_amount: true,
      payment_amount: input.amountPaise,
      description: input.description,
      notes: input.notes,
    });
  }
}

/** Razorpay signs each webhook body with HMAC-SHA256 (hex) using the webhook secret. */
export function verifyWebhookSignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
