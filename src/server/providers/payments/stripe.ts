import Stripe from 'stripe';
import { env } from '@/config/env';
import type { PaymentEvent, Payments } from '../../ports/payments';

/** Marks our own checkouts, so events for ordinary bookings on the same account are left alone. */
const KIND = 'proballer_gift';

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : (v?.id ?? null));

export function toPaymentEvent(e: Stripe.Event): PaymentEvent {
  const base = { id: e.id, type: e.type as string, live: e.livemode, account: e.account ?? null };
  if (e.type.startsWith('checkout.session.')) {
    const s = e.data.object as Stripe.Checkout.Session;
    const ours = s.metadata?.kind === KIND;
    return { ...base, about: 'checkout', sessionRef: s.id, orderRef: ours ? s.client_reference_id : null };
  }
  if (e.type.startsWith('charge.') || e.type.startsWith('refund.')) {
    const ref = idOf((e.data.object as { payment_intent?: string | { id: string } | null }).payment_intent);
    if (ref) return { ...base, about: 'payment', paymentRef: ref };
  }
  return { ...base, about: 'other' };
}

export function stripePayments(): Payments {
  const e = env();
  const api = e.STRIPE_API_URL ? new URL(e.STRIPE_API_URL) : null;
  const stripe = new Stripe(e.STRIPE_SECRET_KEY!, {
    maxNetworkRetries: 2,
    timeout: 15_000,
    ...(api && {
      host: api.hostname,
      port: Number(api.port),
      protocol: api.protocol.replace(':', '') as 'http' | 'https',
    }),
  });
  return {
    mode: e.STRIPE_MODE,
    async createCheckout(r) {
      // Only an opaque order id goes into metadata. Names, addresses and messages stay here.
      const metadata = { kind: KIND, order: r.orderId };
      const s = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          client_reference_id: r.orderId,
          customer_email: r.buyerEmail,
          locale: r.locale,
          line_items: [
            {
              quantity: 1,
              price_data: { currency: r.currency, unit_amount: r.amountCents, product_data: { name: r.productName } },
            },
          ],
          metadata,
          payment_intent_data: { metadata },
          success_url: r.successUrl,
          cancel_url: r.cancelUrl,
        },
        { idempotencyKey: r.idempotencyKey },
      );
      if (!s.url) throw new Error('Checkout returned no address');
      return { sessionRef: s.id, url: s.url };
    },
    async checkout(ref) {
      const s = await stripe.checkout.sessions.retrieve(ref);
      return {
        sessionRef: s.id,
        orderRef: s.metadata?.kind === KIND ? s.client_reference_id : null,
        // "no_payment_required" is not a payment, so it never issues a gift.
        paid: s.payment_status === 'paid',
        amountCents: s.amount_total,
        currency: s.currency,
        paymentRef: idOf(s.payment_intent),
        live: s.livemode,
      };
    },
    async payment(ref) {
      const p = await stripe.paymentIntents.retrieve(ref, { expand: ['latest_charge'] });
      const c = p.latest_charge && typeof p.latest_charge !== 'string' ? p.latest_charge : null;
      return {
        paymentRef: p.id,
        orderRef: p.metadata.kind === KIND ? (p.metadata.order ?? null) : null,
        amountCents: p.amount_received,
        refundedCents: c?.amount_refunded ?? 0,
        disputed: c?.disputed ?? false,
      };
    },
    readEvent: (raw, signature) =>
      toPaymentEvent(stripe.webhooks.constructEvent(raw, signature, e.STRIPE_WEBHOOK_SECRET!)),
  };
}
