/** Hosted checkout. Implementations: Stripe, and a local simulator. */
export interface CheckoutRequest {
  orderId: string;
  amountCents: number;
  currency: 'eur';
  productName: string;
  buyerEmail: string;
  locale: 'lv' | 'en';
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}
export interface CheckoutState {
  sessionRef: string;
  orderRef: string | null;
  paid: boolean;
  amountCents: number | null;
  currency: string | null;
  paymentRef: string | null;
  live: boolean;
}
/** What the provider says about a payment now, whatever order its events arrived in. */
export interface PaymentState {
  paymentRef: string;
  orderRef: string | null;
  amountCents: number;
  refundedCents: number;
  disputed: boolean;
}
export type PaymentEvent = { id: string; type: string; live: boolean; account: string | null } &
  /** orderRef is null for checkouts this module did not create. */
  (
    | { about: 'checkout'; sessionRef: string; orderRef: string | null }
    | { about: 'payment'; paymentRef: string }
    | { about: 'other' }
  );
export interface Payments {
  readonly mode: 'simulated' | 'test' | 'live';
  createCheckout(r: CheckoutRequest): Promise<{ sessionRef: string; url: string }>;
  checkout(sessionRef: string): Promise<CheckoutState>;
  payment(paymentRef: string): Promise<PaymentState>;
  /** Verifies the signature over the untouched request body. Throws when it does not match. */
  readEvent(rawBody: string, signature: string): PaymentEvent;
}
