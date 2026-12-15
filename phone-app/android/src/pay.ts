// Buying water: create the order on the server, then pay.
//
// Real payments: Razorpay checkout (UPI apps such as GPay and PhonePe open from there). The server
// learns of the payment from Razorpay's webhook, never from the app, so the app only reports what
// checkout said and lets the server decide.
// Simulated payments (server PAYMENT_MODE=mock): the app shows its own test payment screen instead.
import RazorpayCheckout, { type CheckoutError } from 'react-native-razorpay';
import { api, type Order } from './api';
import { saveOrder } from './history';

export type PayOutcome =
  /** Checkout reported success, or the server already shows the order as paid. */
  | { kind: 'paid'; order: Order }
  /** Checkout closed without a confirmed payment (cancelled or failed). */
  | { kind: 'not_paid'; order: Order; reason: string }
  /** Payments are simulated: open the test payment screen for this order. */
  | { kind: 'mock'; order: Order };

export async function buy(ml: number, brandColor: string): Promise<PayOutcome> {
  const { order, payment } = await api.createOrder(ml); // throws ApiError / NetworkError
  await saveOrder({ orderId: order.orderId, ml: order.ml, amountPaise: order.amountPaise, createdAt: order.createdAt });

  if (payment.mode === 'mock') return { kind: 'mock', order };

  try {
    await RazorpayCheckout.open({
      key: payment.keyId,
      order_id: payment.orderId,
      amount: payment.amount,
      currency: payment.currency,
      name: 'Water Dispenser',
      description: `${ml} ml drinking water`,
      theme: { color: brandColor },
      notes: { orderId: order.orderId },
    });
    return { kind: 'paid', order };
  } catch (e) {
    // Checkout's error codes are not a reliable signal (a paid order can still report an error if
    // the phone lost its connection), so ask the server what actually happened.
    const latest = await api.order(order.orderId).catch(() => order);
    if (latest.status !== 'awaiting_payment' && latest.status !== 'expired') return { kind: 'paid', order: latest };
    return { kind: 'not_paid', order: latest, reason: checkoutReason(e as CheckoutError) };
  }
}

function checkoutReason(e: CheckoutError | undefined): string {
  const text = e?.description ?? '';
  // Razorpay sends the description either as text or as a JSON string with an error object.
  try {
    const parsed = JSON.parse(text) as { error?: { description?: string } };
    if (parsed.error?.description) return parsed.error.description;
  } catch {
    // plain text
  }
  return text || 'Payment was not completed.';
}
