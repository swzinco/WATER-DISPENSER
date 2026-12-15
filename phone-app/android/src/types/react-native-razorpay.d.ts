// react-native-razorpay ships no types for its main entry; this covers what the app uses.
declare module 'react-native-razorpay' {
  export type CheckoutOptions = {
    key: string;
    order_id: string;
    amount: number;
    currency: string;
    name: string;
    description?: string;
    image?: string;
    prefill?: { contact?: string; email?: string; name?: string };
    theme?: { color?: string };
    notes?: Record<string, string>;
  };
  export type CheckoutSuccess = {
    razorpay_payment_id: string;
    razorpay_order_id?: string;
    razorpay_signature?: string;
  };
  /** Rejected with `{ code, description }` on cancel or failure. */
  export type CheckoutError = { code?: number; description?: string };
  const RazorpayCheckout: {
    open(options: CheckoutOptions): Promise<CheckoutSuccess>;
  };
  export default RazorpayCheckout;
}
