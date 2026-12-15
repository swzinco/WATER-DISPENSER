// Client for the water cloud server's phone app API (cloud/src/http/app.ts, /api).
// No sign-in in v1: orders are anonymous and the app remembers their ids on the phone.
import Constants from 'expo-constants';

const extra = (Constants.expoConfig?.extra ?? {}) as { apiBaseUrl?: string; deviceId?: string };

// Default: app.json extra.apiBaseUrl, the demo server on the dev droplet (works on any network).
// EXPO_PUBLIC_API_BASE_URL (set when starting Metro) overrides it without a rebuild, e.g.
// http://127.0.0.1:3000 for a server on this PC reached through `adb reverse tcp:3000 tcp:3000`.
// Release builds need HTTPS (plugins/withNetworkSecurity.js).
export const API_BASE_URL: string =
  process.env.EXPO_PUBLIC_API_BASE_URL || extra.apiBaseUrl || 'http://127.0.0.1:3000';
/** The one machine this v1 app orders from. */
export const DEVICE_ID: string = extra.deviceId || 'WD001';

const BASE = `${API_BASE_URL}/api`;
const TIMEOUT_MS = 15000;

export type Product = { ml: number; amountPaise: number };

export type Machine = {
  deviceId: string;
  online: boolean;
  busy: boolean;
  ordersWaiting: number;
  /** 'mock' while payments are simulated (no real money). */
  paymentMode?: 'mock' | 'razorpay';
  products: Product[];
};

/** The order status as the server reports it to the app. */
export type OrderStatus =
  | 'awaiting_payment'
  | 'queued'
  | 'dispensing'
  | 'done'
  | 'partial'
  | 'refunding'
  | 'refunded'
  | 'refund_issue'
  | 'expired';

export type Order = {
  orderId: string;
  deviceId: string;
  ml: number;
  amountPaise: number;
  status: OrderStatus;
  dispensedMl: number | null;
  failReason: string | null;
  createdAt: string;
  paidAt: string | null;
  finishedAt: string | null;
};

/** How to pay for a new order: real Razorpay checkout, or the app's test payment screen. */
export type PaymentInfo =
  | { mode: 'razorpay'; keyId: string; orderId: string; amount: number; currency: string }
  | { mode: 'mock'; amount: number; currency: string };

export type CreatedOrder = { order: Order; payment: PaymentInfo };

/** An error answer from the server. `status` is its code, e.g. 'machine_offline'. */
export class ApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly status: string,
  ) {
    super(status);
  }
}

/** The phone could not reach the server (no internet, server down, timeout). */
export class NetworkError extends Error {
  constructor() {
    super('network');
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  const json = (await res.json().catch(() => null)) as any;
  if (!res.ok) throw new ApiError(res.status, typeof json?.status === 'string' ? json.status : `http_${res.status}`);
  return json as T;
}

export const api = {
  machine: () => request<Machine>('GET', `/machine?deviceId=${encodeURIComponent(DEVICE_ID)}`),
  createOrder: (ml: number) => request<CreatedOrder>('POST', '/orders', { ml, deviceId: DEVICE_ID }),
  order: (id: string) => request<Order>('GET', `/orders/${encodeURIComponent(id)}`),
  /** Simulated payment (server in mock mode only). */
  mockPay: (id: string) => request<Order>('POST', `/orders/${encodeURIComponent(id)}/mock-pay`),
};

/** A message for the customer about a failed request. */
export function errorText(e: unknown): string {
  if (e instanceof NetworkError) return 'No connection. Check your internet and try again.';
  if (e instanceof ApiError) {
    switch (e.status) {
      case 'machine_offline':
        return 'The machine is offline right now. Please try again later.';
      case 'payment_gateway_error':
        return 'Payments are not available right now. Please try again in a minute.';
      case 'too_many_requests':
        return 'Too many attempts. Please wait a minute and try again.';
      case 'unknown_order':
        return 'This order was not found.';
    }
  }
  return 'Something went wrong. Please try again.';
}
