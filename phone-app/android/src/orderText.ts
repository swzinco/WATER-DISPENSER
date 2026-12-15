// What the customer is told for each order status.
import type { Order, OrderStatus } from './api';

export const rupees = (paise: number) => (paise % 100 === 0 ? `₹${paise / 100}` : `₹${(paise / 100).toFixed(2)}`);

/** Statuses after which the order never changes again (the status screen stops polling). */
export const FINAL: OrderStatus[] = ['done', 'partial', 'refunded', 'refund_issue', 'expired'];

export type Tone = 'progress' | 'good' | 'warning' | 'bad' | 'neutral';

export function describe(o: Order): { title: string; message: string; tone: Tone } {
  const amount = rupees(o.amountPaise);
  switch (o.status) {
    case 'awaiting_payment':
      return { title: 'Waiting for payment', tone: 'neutral',
        message: 'Waiting for the payment to be confirmed. If you cancelled, no money was taken.' };
    case 'queued':
      return { title: 'Payment received', tone: 'progress',
        message: 'Your water is next in line. Go to the machine and place your bottle under the tap.' };
    case 'dispensing':
      return { title: 'Dispensing', tone: 'progress',
        message: `Keep your bottle under the tap. ${o.ml} ml is being dispensed.` };
    case 'done':
      return { title: 'Enjoy your water', tone: 'good', message: `${o.dispensedMl ?? o.ml} ml dispensed.` };
    case 'partial':
      return { title: 'Partly dispensed', tone: 'warning',
        message: `The machine stopped after ${o.dispensedMl ?? 0} ml of ${o.ml} ml. Contact support if you need help.` };
    case 'refunding':
      return { title: 'Refund in progress', tone: 'warning',
        message: `The machine could not dispense your water. ${amount} is being refunded to the account you paid from.` };
    case 'refunded':
      return { title: 'Refunded', tone: 'warning',
        message: `The machine could not dispense your water, so ${amount} was refunded to the account you paid from. Banks usually take 5–7 working days to show it.` };
    case 'refund_issue':
      return { title: 'Refund delayed', tone: 'bad',
        message: `Your ${amount} refund could not be sent automatically. Our team has been alerted and will refund you. Keep this order ID: ${o.orderId}` };
    case 'expired':
      return { title: 'Order expired', tone: 'neutral', message: 'No payment was received for this order. No money was taken.' };
  }
}

/** Progress steps shown on the status screen: 0 paid, 1 dispensing, 2 done; -1 when not on this path. */
export function step(status: OrderStatus): number {
  switch (status) {
    case 'queued':
      return 0;
    case 'dispensing':
      return 1;
    case 'done':
      return 2;
    default:
      return -1;
  }
}
