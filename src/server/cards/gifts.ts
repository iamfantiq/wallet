import { z } from 'zod';
import { env } from '@/config/env';
import { digest, fingerprint } from '@/lib/crypto';
import { fail } from '@/lib/errors';
import { localToInstant } from '@/lib/time';
import { log } from '@/lib/log';
import { maybe, one, pool, transaction, type Tx } from '../db';
import { limit } from '../rate-limit';
import { payments } from '../providers/payments';
import { reservations } from '../reservations';
import type { CustomerSession } from '../auth/sessions';
import type { CheckoutState, PaymentEvent, PaymentState } from '../ports/payments';
import { issueCredential } from './credentials';
import { scheduleDelivery } from './deliveries';
import { assertGiftAmount, createGift, emailText, GIFT_DESIGNS, lineText, localeText, type GiftDesign } from './issue';
import { audit, changed, enqueue, SYSTEM } from './ledger';
import { placeHold, resendGift, voidGift } from './manage';
import { loadCard } from './model';
import { maskEmail } from './redeem';

// ---------------------------------------------------------------- orders

export const orderInput = z.object({
  amountCents: z.number().int(),
  design: z.enum(GIFT_DESIGNS),
  buyerEmail: emailText,
  recipientName: lineText(60),
  recipientEmail: emailText,
  senderName: lineText(60).optional(),
  message: z.string().trim().max(300).optional(),
  delivery: z.union([
    z.object({ when: z.literal('now') }),
    z.object({
      when: z.literal('later'),
      date: z.string().max(10),
      time: z.string().regex(/^\d{2}:\d{2}$/),
      repeated: z.enum(['first', 'second']).optional(),
    }),
  ]),
  termsVersion: z.string().max(60),
  locale: localeText,
});
export type OrderInput = z.infer<typeof orderInput>;

export function deliveryInstant(d: OrderInput['delivery'], now = new Date()): Date | null {
  if (d.when === 'now') return null;
  if (!env().FEATURE_SCHEDULED_EMAIL) fail('FEATURE_DISABLED', { field: 'delivery' });
  const at = localToInstant(d.date, d.time, d.repeated);
  if (at <= now) fail('INVALID_TIME', { reason: 'past' });
  if (at.getTime() > now.getTime() + env().GIFT_MAX_SCHEDULE_DAYS * 86_400_000)
    fail('INVALID_TIME', { reason: 'too_far' });
  return at;
}

interface OrderRow {
  id: string;
  buyer_email: string;
  buyer_digest: Buffer;
  fingerprint: Buffer;
  amount_cents: number;
  design: GiftDesign;
  locale: 'lv' | 'en';
  recipient_name: string;
  recipient_email: string;
  sender_name: string | null;
  message: string | null;
  deliver_at: Date | null;
  payment_state: 'pending' | 'paid' | 'failed' | 'expired' | 'refunded' | 'review';
  payment_mode: string;
  card_id: string | null;
  created_at: Date;
}

/** Freezes the order first, then opens hosted checkout. Calling again with the same key continues the same order. */
export async function startCheckout(input: OrderInput, buyerToken: string, key: string, ip: string) {
  if (!env().FEATURE_GIFT_SALES) fail('FEATURE_DISABLED');
  await limit(`checkout:${ip}`, 20, 3600);
  assertGiftAmount(input.amountCents);
  if (input.termsVersion !== env().GIFT_TERMS_VERSION) fail('BAD_REQUEST', { field: 'termsVersion' });
  const deliverAt = deliveryInstant(input.delivery);
  const print = fingerprint(input);
  await pool().query(
    `insert into cards.orders (buyer_email, buyer_digest, request_key, fingerprint, amount_cents, design, locale, recipient_name,
       recipient_email, sender_name, message, deliver_at, terms_version, payment_mode)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (request_key) do nothing`,
    [
      input.buyerEmail,
      digest(buyerToken),
      key,
      print,
      input.amountCents,
      input.design,
      input.locale,
      input.recipientName,
      input.recipientEmail,
      input.senderName ?? null,
      input.message || null,
      deliverAt,
      input.termsVersion,
      payments().mode,
    ],
  );
  const order = await one<OrderRow>(pool(), 'select * from cards.orders where request_key = $1', [key]);
  if (!order.fingerprint.equals(print) || !order.buyer_digest.equals(digest(buyerToken))) fail('IDEMPOTENCY_MISMATCH');
  return openCheckout(order);
}

async function openCheckout(order: OrderRow): Promise<{ orderId: string; url: string }> {
  if (order.payment_state !== 'pending') fail('NOT_ALLOWED_NOW', { reason: order.payment_state, orderId: order.id });
  const open = await maybe<{ session_ref: string; url: string }>(
    pool(),
    `select session_ref, url from cards.checkout_sessions where order_id = $1 and state = 'open' order by created_at desc limit 1`,
    [order.id],
  );
  if (open) return { orderId: order.id, url: open.url };
  const { n } = await one<{ n: number }>(
    pool(),
    'select count(*) as n from cards.checkout_sessions where order_id = $1',
    [order.id],
  );
  const back = `${env().APP_BASE_URL}/${order.locale}/gifts`;
  const s = await payments().createCheckout({
    orderId: order.id,
    amountCents: order.amount_cents,
    currency: 'eur',
    productName: order.locale === 'lv' ? 'ProBaller Arena dāvanu karte' : 'ProBaller Arena gift card',
    buyerEmail: order.buyer_email,
    locale: order.locale,
    successUrl: `${back}/orders/${order.id}`,
    cancelUrl: `${back}?cancelled=1`,
    idempotencyKey: `gift-${order.id}-${n + 1}`,
  });
  await pool().query(
    'insert into cards.checkout_sessions (session_ref, order_id, url) values ($1,$2,$3) on conflict do nothing',
    [s.sessionRef, order.id, s.url],
  );
  return { orderId: order.id, url: s.url };
}

/** Visible to the browser that placed the order, or to the signed-in buyer. Never includes a claim link or QR. */
export async function orderForBuyer(orderId: string, buyerToken: string | undefined, session: CustomerSession | null) {
  const o = await maybe<
    OrderRow & { delivery: string | null; sent_at: Date | null; claimed_at: Date | null; number: string | null }
  >(
    pool(),
    `select o.*, d.state as delivery, d.sent_at, g.claimed_at, c.public_number as number from cards.orders o
     left join cards.cards c on c.id = o.card_id
     left join cards.gift_claims g on g.card_id = o.card_id
     left join lateral (select state, sent_at from cards.deliveries where card_id = o.card_id and kind = 'gift'
       order by created_at desc limit 1) d on true
     where o.id = $1`,
    [orderId],
  );
  const mine = o && ((buyerToken && o.buyer_digest.equals(digest(buyerToken))) || session?.email === o.buyer_email);
  if (!o || !mine) return fail('NOT_FOUND');
  return {
    id: o.id,
    state: o.payment_state,
    simulated: o.payment_mode === 'simulated',
    amountCents: o.amount_cents,
    design: o.design,
    recipientName: o.recipient_name,
    recipientEmail: maskEmail(o.recipient_email),
    message: o.message,
    senderName: o.sender_name,
    deliverAt: o.deliver_at,
    giftNumber: o.number,
    delivery: o.payment_state === 'paid' ? (o.claimed_at ? 'claimed' : o.delivery) : null,
    sentAt: o.sent_at,
  };
}

// ---------------------------------------------------------------- payment events

const RELEVANT = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.closed',
]);

/** Stores a verified event before it is acknowledged. The work happens afterwards, from the queue. */
export async function acceptPaymentEvent(e: PaymentEvent): Promise<'stored' | 'duplicate' | 'ignored'> {
  const p = payments();
  if (e.live !== (p.mode === 'live')) return 'ignored';
  const account = env().STRIPE_ACCOUNT_ID;
  if (e.account && e.account !== account) return 'ignored';
  if (e.about === 'other' || !RELEVANT.has(e.type)) return 'ignored';
  const ref = e.about === 'checkout' ? e.sessionRef : e.paymentRef;
  // Sessions this module did not create belong to the existing booking payments.
  if (e.about === 'checkout' && !e.orderRef) return 'ignored';
  return transaction(async (tx) => {
    const r = await tx.query(
      `insert into cards.event_inbox (provider, event_id, type, object_ref, payload) values ('payments',$1,$2,$3,$4) on conflict do nothing`,
      [e.id, e.type, ref, JSON.stringify({ about: e.about, ref })],
    );
    if (!r.rowCount) return 'duplicate';
    await enqueue(tx, 'payment_event', { eventId: e.id }, { key: `payment-event:${e.id}` });
    return 'stored';
  });
}

export async function processPaymentEvent(eventId: string) {
  const e = await one<{ type: string; state: string; payload: { about: 'checkout' | 'payment'; ref: string } }>(
    pool(),
    `select type, state, payload from cards.event_inbox where provider = 'payments' and event_id = $1`,
    [eventId],
  );
  if (e.state === 'done' || e.state === 'ignored') return;
  let note: string;
  if (e.payload.about === 'checkout') {
    // Always the provider's current view. The event only says "look again".
    const s = await payments().checkout(e.payload.ref);
    const p = s.paid && s.paymentRef ? await payments().payment(s.paymentRef) : null;
    note = await transaction((tx) => (p ? fulfil(tx, s, p) : checkoutEnded(tx, s, e.type)));
  } else {
    const p = await payments().payment(e.payload.ref);
    note = await transaction((tx) => reconcilePayment(tx, p));
  }
  await pool().query(
    `update cards.event_inbox set state = $2, note = $3, processed_at = now() where provider = 'payments' and event_id = $1`,
    [eventId, note === 'not ours' ? 'ignored' : 'done', note],
  );
}

async function lockOrder(tx: Tx, id: string | null): Promise<OrderRow | undefined> {
  if (!id || !z.uuid().safeParse(id).success) return undefined;
  return maybe<OrderRow>(tx, 'select * from cards.orders where id = $1 for update', [id]);
}

async function checkoutEnded(tx: Tx, s: CheckoutState, type: string): Promise<string> {
  const order = await lockOrder(tx, s.orderRef);
  if (!order) return 'not ours';
  if (type.endsWith('completed')) return 'waiting for the payment to clear';
  const state = type.endsWith('expired') ? 'expired' : 'failed';
  await tx.query('update cards.checkout_sessions set state = $2 where session_ref = $1', [s.sessionRef, state]);
  const other = await maybe(tx, `select 1 from cards.checkout_sessions where order_id = $1 and state = 'open'`, [
    order.id,
  ]);
  if (order.payment_state === 'pending' && !other)
    await tx.query('update cards.orders set payment_state = $2 where id = $1', [order.id, state]);
  return state;
}

async function fulfil(tx: Tx, s: CheckoutState, p: PaymentState): Promise<string> {
  const order = await lockOrder(tx, s.orderRef);
  if (!order) return 'not ours';
  await tx.query(`update cards.checkout_sessions set state = 'complete' where session_ref = $1`, [s.sessionRef]);
  const known = await maybe<{ role: string }>(tx, 'select role from cards.payments where payment_ref = $1', [
    p.paymentRef,
  ]);
  if (known && known.role !== 'unmatched') return 'already handled';

  const matches =
    s.amountCents === order.amount_cents &&
    p.amountCents === order.amount_cents &&
    s.currency === 'eur' &&
    s.live === (order.payment_mode === 'live') &&
    !!(await maybe(tx, 'select 1 from cards.checkout_sessions where session_ref = $1 and order_id = $2', [
      s.sessionRef,
      order.id,
    ]));
  const paidBefore = await maybe(tx, `select 1 from cards.payments where order_id = $1 and role = 'fulfilled'`, [
    order.id,
  ]);
  const refundedFully = p.refundedCents >= p.amountCents;
  const role = !matches ? 'rejected' : paidBefore ? 'extra' : refundedFully ? 'rejected' : 'fulfilled';
  await tx.query(
    `insert into cards.payments (payment_ref, order_id, amount_cents, role, needs_review, note)
     values ($1,$2,$3,$4,$5,$6) on conflict (payment_ref) do update
       set order_id = $2, amount_cents = $3, role = $4, needs_review = $5, note = $6, updated_at = now()`,
    [
      p.paymentRef,
      order.id,
      p.amountCents,
      role,
      role === 'extra' || !matches,
      !matches
        ? 'does not match the order'
        : role === 'extra'
          ? 'second payment for one order'
          : refundedFully
            ? 'refunded before issue'
            : null,
    ],
  );
  if (!matches) {
    if (!paidBefore) await tx.query(`update cards.orders set payment_state = 'review' where id = $1`, [order.id]);
    log.error('gift payment does not match its order', { id: order.id });
    return 'mismatch: needs review';
  }
  if (role === 'extra') {
    log.error('second payment for one gift order', { id: order.id });
    return 'second payment: needs review';
  }
  if (refundedFully) {
    await tx.query(`update cards.orders set payment_state = 'refunded' where id = $1`, [order.id]);
    return 'refunded before issue';
  }

  const cardId = await createGift(tx, SYSTEM, {
    amountCents: order.amount_cents,
    design: order.design,
    recipientName: order.recipient_name,
    recipientEmail: order.recipient_email,
    senderName: order.sender_name,
    message: order.message,
    locale: order.locale,
    origin: 'online_sale',
    promotional: false,
    sourceRef: `order:${order.id}`,
    orderId: order.id,
    deliverAt: order.deliver_at,
  });
  await tx.query(`update cards.orders set payment_state = 'paid', paid_at = now(), card_id = $2 where id = $1`, [
    order.id,
    cardId,
  ]);
  await scheduleDelivery(tx, {
    kind: 'buyer_receipt',
    orderId: order.id,
    key: `receipt:${order.id}`,
    to: order.buyer_email,
    locale: order.locale,
  });
  await audit(tx, SYSTEM, 'gift.sold', cardId, { orderId: order.id });
  // A refund or dispute can be on record before the success event is processed.
  if (p.refundedCents > 0 || p.disputed) await reconcilePayment(tx, p);
  return 'gift issued';
}

/** Applies refunds and disputes. Only an increase acts, so repeated or reordered events change nothing. */
async function reconcilePayment(tx: Tx, p: PaymentState): Promise<string> {
  const order = await lockOrder(tx, p.orderRef);
  if (!order) return 'not ours';
  await tx.query(
    'insert into cards.payments (payment_ref, order_id, amount_cents) values ($1,$2,$3) on conflict (payment_ref) do nothing',
    [p.paymentRef, order.id, p.amountCents],
  );
  const row = await one<{ role: string; refunded_cents: number; disputed: boolean }>(
    tx,
    'select role, refunded_cents, disputed from cards.payments where payment_ref = $1 for update',
    [p.paymentRef],
  );
  const refundGrew = p.refundedCents > row.refunded_cents;
  const newDispute = p.disputed && !row.disputed;
  if (p.refundedCents < row.refunded_cents) {
    // A refund that failed later. Value was already blocked, so a person decides what happens next.
    await tx.query(
      `update cards.payments set needs_review = true, note = 'refund did not complete' where payment_ref = $1`,
      [p.paymentRef],
    );
    return 'refund did not complete: needs review';
  }
  if (!refundGrew && !newDispute) return 'no change';
  await tx.query(
    'update cards.payments set refunded_cents = greatest(refunded_cents, $2), disputed = disputed or $3, updated_at = now() where payment_ref = $1',
    [p.paymentRef, p.refundedCents, p.disputed],
  );
  // An extra or rejected payment has no gift behind it. Refunding it is the expected clean-up.
  if (row.role !== 'fulfilled' || !order.card_id) return 'recorded';

  const c = await loadCard(tx, order.card_id, { lock: true });
  const everUsed = await maybe(
    tx,
    `select 1 from cards.operations where card_id = $1 and kind in ('gift','adjustment')`,
    [c.row.id],
  );
  if (refundGrew && p.refundedCents >= p.amountCents && !everUsed && !p.disputed) {
    await voidGift(tx, c.row.id, SYSTEM, 'Payment refunded in full', order.id);
    await tx.query(`update cards.orders set payment_state = 'refunded' where id = $1`, [order.id]);
    return 'gift voided';
  }
  let held = false;
  if (refundGrew) held = await placeHold(tx, c.row.id, 'refund_review', 'Refund needs review', 'payments');
  if (newDispute) held = (await placeHold(tx, c.row.id, 'dispute', 'Payment disputed', 'payments')) || held;
  await tx.query('update cards.payments set needs_review = true where payment_ref = $1', [p.paymentRef]);
  await tx.query(`update cards.orders set payment_state = 'review' where id = $1`, [order.id]);
  if (held) await changed(tx, c.row.id);
  return 'gift frozen for review';
}

// ---------------------------------------------------------------- claiming

interface ClaimRow {
  card_id: string;
  recipient_name: string;
  recipient_email: string;
  sender_name: string | null;
  message: string | null;
  design: GiftDesign;
  token_expires_at: Date;
  claimed_at: Date | null;
  claimed_by: string | null;
}
const claimByToken = (tx: Tx, token: string) =>
  maybe<ClaimRow>(tx, 'select * from cards.gift_claims where token_digest = $1', [digest(token)]);

/** What the holder of a claim link may see. Reading it changes nothing. */
export async function viewClaim(token: string, ip: string) {
  await limit(`claim-view:${ip}`, 60, 600);
  return transaction(async (tx) => {
    const g = (await claimByToken(tx, token)) ?? fail('NOT_FOUND');
    const expired = g.token_expires_at <= new Date();
    // An expired link shows nothing about the gift. It can only ask for a fresh one.
    if (expired && !g.claimed_at) return { state: 'expired' as const };
    if (g.claimed_at) return { state: 'claimed' as const };
    const c = await loadCard(tx, g.card_id);
    return {
      state: c.holds.length ? ('held' as const) : ('open' as const),
      recipientName: g.recipient_name,
      recipientEmail: maskEmail(g.recipient_email),
      senderName: g.sender_name,
      message: g.message,
      design: g.design,
      amountCents: c.total,
    };
  });
}

/** Binds the gift to one verified owner. Parallel attempts queue on the card row and only one can win. */
export async function claimGift(session: CustomerSession, token: string): Promise<{ cardId: string }> {
  await limit(`claim:${session.customerRef}`, 20, 600);
  return transaction(async (tx) => {
    const seen = (await claimByToken(tx, token)) ?? fail('NOT_FOUND');
    const c = await loadCard(tx, seen.card_id, { lock: true });
    const g = (await claimByToken(tx, token)) ?? fail('LINK_EXPIRED');
    if (g.claimed_at) return g.claimed_by === session.customerRef ? { cardId: c.row.id } : fail('ALREADY_CLAIMED');
    if (session.email !== g.recipient_email) fail('WRONG_ACCOUNT', { expected: maskEmail(g.recipient_email) });
    if (g.token_expires_at <= new Date()) fail('LINK_EXPIRED');
    if (c.row.state === 'void') fail('VOID');
    if (c.holds.length) fail('FROZEN');
    // The email was verified at sign-in, so the owner is the account behind it.
    const owner = await reservations().ensureCustomer(tx, { email: session.email, name: g.recipient_name });
    if (owner.ref !== session.customerRef) fail('WRONG_ACCOUNT');
    await tx.query(`update cards.cards set state = 'active', customer_ref = $2 where id = $1`, [c.row.id, owner.ref]);
    await tx.query('update cards.gift_claims set claimed_at = now(), claimed_by = $2 where card_id = $1', [
      c.row.id,
      owner.ref,
    ]);
    await issueCredential(tx, c.row.id);
    await audit(tx, { kind: 'customer', id: owner.ref }, 'gift.claim', c.row.id);
    await changed(tx, c.row.id);
    return { cardId: c.row.id };
  });
}

/** An expired link can only send a new one to the address already on the gift. */
export async function renewClaimLink(token: string, ip: string) {
  await limit(`claim-resend:${ip}`, 5, 3600);
  await limit(`claim-resend:${token}`, 3, 86_400);
  await transaction(async (tx) => {
    const g = (await claimByToken(tx, token)) ?? fail('NOT_FOUND');
    const c = await loadCard(tx, g.card_id, { lock: true });
    if (g.claimed_at) fail('ALREADY_CLAIMED');
    if (c.row.state !== 'unclaimed' || c.holds.length) fail('NOT_ALLOWED_NOW');
    await resendGift(tx, g.card_id, `renew:${digest(token).toString('hex').slice(0, 16)}`);
    await audit(tx, SYSTEM, 'gift.link_renewed', g.card_id);
  });
}
