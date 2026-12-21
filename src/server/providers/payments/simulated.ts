import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { env } from '@/config/env';
import { keyedDigest } from '@/lib/crypto';
import { fail } from '@/lib/errors';
import { maybe, one, pool } from '../../db';
import type { Payments } from '../../ports/payments';
import { toPaymentEvent } from './stripe';

/**
 * SIMULATION. No money moves. It keeps checkouts in the fixture schema and sends events in Stripe's
 * format, signed with a local secret, through the same webhook route the real provider uses.
 */
interface Row {
  id: string;
  order_ref: string;
  amount_cents: number;
  currency: string;
  success_url: string;
  cancel_url: string;
  state: 'open' | 'paid' | 'expired' | 'failed';
  payment_ref: string | null;
  refunded_cents: number;
  disputed: boolean;
}
const tools = new Stripe('sk_test_simulated');
const secret = () => `whsec_${keyedDigest('simulated-webhook', 'v1').toString('hex')}`;
export const simulatedCheckout = async (id: string) =>
  (await maybe<Row>(pool(), 'select * from fixture.checkouts where id = $1', [id])) ?? fail('NOT_FOUND');

export const simulatedPayments: Payments = {
  mode: 'simulated',
  async createCheckout(r) {
    const id = `sim_${r.idempotencyKey}`;
    await pool().query(
      `insert into fixture.checkouts (id, order_ref, amount_cents, currency, success_url, cancel_url) values ($1,$2,$3,$4,$5,$6)
       on conflict (id) do nothing`,
      [id, r.orderId, r.amountCents, r.currency, r.successUrl, r.cancelUrl],
    );
    return { sessionRef: id, url: `${env().APP_BASE_URL}/dev/checkout/${id}` };
  },
  async checkout(ref) {
    const s = await simulatedCheckout(ref);
    return {
      sessionRef: s.id,
      orderRef: s.order_ref,
      paid: s.state === 'paid',
      amountCents: s.amount_cents,
      currency: s.currency,
      paymentRef: s.payment_ref,
      live: false,
    };
  },
  async payment(ref) {
    const s = await one<Row>(pool(), 'select * from fixture.checkouts where payment_ref = $1', [ref]);
    return {
      paymentRef: ref,
      orderRef: s.order_ref,
      amountCents: s.amount_cents,
      refundedCents: s.refunded_cents,
      disputed: s.disputed,
    };
  },
  readEvent: (raw, signature) => toPaymentEvent(tools.webhooks.constructEvent(raw, signature, secret())),
};

export type SimulatedOutcome = 'paid' | 'failed' | 'expired' | 'refund' | 'partial_refund' | 'dispute';
/** Changes the simulated provider state and returns the signed event it would send. */
export async function simulate(id: string, outcome: SimulatedOutcome): Promise<{ body: string; signature: string }> {
  const set = {
    paid: `state = 'paid', payment_ref = coalesce(payment_ref, 'simpay_' || id)`,
    failed: `state = 'failed'`,
    expired: `state = 'expired'`,
    refund: 'refunded_cents = amount_cents',
    partial_refund: 'refunded_cents = amount_cents / 2',
    dispute: 'disputed = true',
  }[outcome];
  const s = await one<Row>(pool(), `update fixture.checkouts set ${set} where id = $1 returning *`, [id]);
  const type = {
    paid: 'checkout.session.completed',
    failed: 'checkout.session.async_payment_failed',
    expired: 'checkout.session.expired',
    refund: 'charge.refunded',
    partial_refund: 'charge.refunded',
    dispute: 'charge.dispute.created',
  }[outcome];
  const object = type.startsWith('checkout')
    ? { id: s.id, client_reference_id: s.order_ref, metadata: { kind: 'proballer_gift' } }
    : { id: `simobj_${s.id}`, payment_intent: s.payment_ref };
  return signSimulated({ id: `evt_${randomUUID()}`, type, livemode: false, data: { object } });
}
export function signSimulated(event: object): { body: string; signature: string } {
  const body = JSON.stringify({ object: 'event', ...event });
  return { body, signature: tools.webhooks.generateTestHeaderString({ payload: body, secret: secret() }) };
}
