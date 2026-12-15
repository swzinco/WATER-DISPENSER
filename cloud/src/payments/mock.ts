// Simulated payments (PAYMENT_MODE=mock): no gateway, no money. Orders get made-up ids and are
// paid through the test endpoints in http/app.ts. Refunds are recorded but nothing is sent anywhere.
import { randomBytes } from 'node:crypto';
import type { PaymentGateway } from '../orders/service.js';

const id = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;

export class MockGateway implements PaymentGateway {
  async createOrder() {
    return { id: id('mock_order') };
  }
  async refund() {
    return { id: id('mock_rfnd') };
  }
}

/** A made-up payment id for a simulated payment. */
export const mockPaymentId = () => id('mock_pay');
