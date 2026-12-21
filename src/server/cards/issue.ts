import { z } from 'zod';
import { env } from '@/config/env';
import { fail } from '@/lib/errors';
import { addDays, dayEndExclusive, dayStart, localDate } from '@/lib/time';
import { maybe, one, transaction, type Tx } from '../db';
import { reservations } from '../reservations';
import { normalizeEmail, requirePermission, type StaffSession } from '../auth/sessions';
import type { Lang, Membership } from '../ports/reservations';
import { issueCredential } from './credentials';
import { audit, changed, enqueue, once, record, SYSTEM, type Actor } from './ledger';
import { toSnapshot, type ProductSnapshot } from './model';
import { scheduleDelivery } from './deliveries';

export const GIFT_DESIGNS = ['orange', 'night', 'court'] as const;
export type GiftDesign = (typeof GIFT_DESIGNS)[number];
const GIFT_NAME = { lv: 'Dāvanu karte', en: 'Gift Card' };

export const staffActor = (s: StaffSession): Actor => ({ kind: 'staff', id: s.staffId });

/** Single-line text that ends up in mail headers or on a pass: no control characters. */
export const lineText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v), 'control characters are not allowed');
export const emailText = z.email().max(200).transform(normalizeEmail);
export const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const localeText = z.enum(['lv', 'en']);
export const idempotencyKey = z.string().regex(/^[\w-]{16,80}$/);

export function assertGiftAmount(cents: number) {
  const e = env();
  if (!Number.isSafeInteger(cents) || cents < e.GIFT_MIN_CENTS || cents > e.GIFT_MAX_CENTS || cents % e.GIFT_STEP_CENTS)
    fail('BAD_REQUEST', {
      field: 'amountCents',
      min: e.GIFT_MIN_CENTS,
      max: e.GIFT_MAX_CENTS,
      step: e.GIFT_STEP_CENTS,
    });
}

async function memberNumber(tx: Tx, customerRef: string): Promise<string> {
  const found = await maybe<{ member_number: string }>(
    tx,
    'select member_number from cards.members where customer_ref = $1',
    [customerRef],
  );
  if (found) return found.member_number;
  await tx.query(
    `insert into cards.members (customer_ref, member_number)
     values ($1, 'PB-' || lpad(nextval('cards.member_number_seq')::text, 6, '0')) on conflict (customer_ref) do nothing`,
    [customerRef],
  );
  return (
    await one<{ member_number: string }>(tx, 'select member_number from cards.members where customer_ref = $1', [
      customerRef,
    ])
  ).member_number;
}

/** Creates the card for a membership that already exists in the booking system. Grants nothing. */
export async function cardForMembership(
  tx: Tx,
  actor: Actor,
  m: Membership,
  opts: { origin: 'linked' | 'desk_sale' | 'complimentary'; sourceRef?: string; locale: Lang; reason?: string },
): Promise<string> {
  const existing = await maybe<{ id: string }>(tx, 'select id from cards.cards where entitlement_ref = $1', [m.ref]);
  if (existing) return fail('ALREADY_ISSUED', { cardId: existing.id });
  const number = await memberNumber(tx, m.customerRef);
  // The member row is locked so two cards for one member cannot take the same suffix.
  await tx.query('select 1 from cards.members where customer_ref = $1 for update', [m.customerRef]);
  const row = await maybe<{ id: string }>(
    tx,
    `insert into cards.cards (public_number, type, customer_ref, entitlement_ref, state, origin, source_ref, product, locale)
     select $1 || '-' || (count(*) + 1), 'membership', $2, $3, 'active', $4, $5, $6, $7
       from cards.cards where customer_ref = $2 and type = 'membership'
     on conflict do nothing returning id`,
    [
      number,
      m.customerRef,
      m.ref,
      opts.origin,
      opts.sourceRef ?? null,
      JSON.stringify(toSnapshot(m.product)),
      opts.locale,
    ],
  );
  if (!row) return fail('ALREADY_ISSUED');
  await issueCredential(tx, row.id);
  await record(tx, actor, {
    card_id: row.id,
    kind: 'issue',
    unit: 'visit',
    // Linking records the balance it found. Only a new sale adds visits.
    delta: opts.origin === 'linked' ? 0 : m.current.visitsTotal,
    balance_after: m.current.visitsLeft,
    external_ref: opts.sourceRef ?? m.ref,
    reason: opts.reason ?? null,
    details: { origin: opts.origin, startsAt: m.current.startsAt, endsAt: m.current.endsAt },
  });
  await refreshAt(tx, row.id, m.current.startsAt);
  return row.id;
}
/** A period can begin without anyone touching the card. This makes the installed passes show it. */
async function refreshAt(tx: Tx, cardId: string, at: Date) {
  if (at > new Date()) await enqueue(tx, 'card_refresh', { cardId }, { runAt: at });
}

/**
 * Hook for the booking system: call it in the transaction that uses, returns or corrects a visit, or
 * renews a membership, outside this module. It only queues work, so it takes no lock on the card.
 */
export async function membershipChanged(tx: Tx, membershipRef: string): Promise<void> {
  const card = await maybe<{ id: string }>(tx, 'select id from cards.cards where entitlement_ref = $1', [
    membershipRef,
  ]);
  if (card) await enqueue(tx, 'card_refresh', { cardId: card.id });
}

/**
 * Hook for the booking system: call it in the transaction that confirms a membership purchase, or later
 * from the importer. Safe to call again.
 */
export async function ensureMembershipCard(
  tx: Tx,
  membershipRef: string,
  locale: Lang,
): Promise<{ cardId: string; created: boolean }> {
  const m = (await reservations().membership(tx, membershipRef, { lock: true })) ?? fail('NOT_FOUND');
  const existing = await maybe<{ id: string }>(tx, 'select id from cards.cards where entitlement_ref = $1', [m.ref]);
  if (existing) return { cardId: existing.id, created: false };
  return { cardId: await cardForMembership(tx, SYSTEM, m, { origin: 'linked', locale }), created: true };
}

/** First day to last day inclusive: a 60-day card starting on the 1st is valid through day 60. */
export function periodFor(startDate: string, validityDays: number) {
  return { startsAt: dayStart(startDate), endsAt: dayEndExclusive(addDays(startDate, validityDays - 1)) };
}

export const issueInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('link'),
    membershipRef: z.string().min(1).max(100),
    locale: localeText,
    sendEmail: z.boolean(),
  }),
  z.object({
    kind: z.literal('membership'),
    customer: z.union([
      z.object({ ref: z.string().min(1).max(100) }),
      z.object({ email: emailText, name: lineText(80), phone: lineText(30).optional() }),
    ]),
    productCode: z.string().min(1).max(50),
    startDate: dateText,
    basis: z.discriminatedUnion('type', [
      z.object({ type: z.literal('sale'), reference: lineText(80) }),
      z.object({ type: z.literal('complimentary'), reason: lineText(200) }),
    ]),
    locale: localeText,
    sendEmail: z.boolean(),
  }),
  z.object({
    kind: z.literal('gift'),
    amountCents: z.number().int(),
    design: z.enum(GIFT_DESIGNS),
    recipientName: lineText(60),
    recipientEmail: emailText,
    senderName: lineText(60).optional(),
    message: z.string().trim().max(300).optional(),
    basis: z.discriminatedUnion('type', [
      z.object({ type: z.literal('sale'), reference: lineText(80) }),
      z.object({ type: z.literal('complimentary'), reason: lineText(200) }),
    ]),
    locale: localeText,
  }),
]);
export type IssueInput = z.infer<typeof issueInput>;

export async function issueCard(staff: StaffSession, input: IssueInput, key: string) {
  if (!env().FEATURE_DESK_ISSUE) fail('FEATURE_DISABLED');
  requirePermission(staff, 'cards.issue');
  const complimentary = input.kind !== 'link' && input.basis.type === 'complimentary';
  if (complimentary) requirePermission(staff, 'cards.complimentary');
  const actor = staffActor(staff);

  return transaction((tx) =>
    once(tx, `issue:${staff.staffId}`, key, input, async () => {
      let cardId: string;
      if (input.kind === 'gift') {
        assertGiftAmount(input.amountCents);
        cardId = await createGift(tx, actor, {
          ...input,
          origin: complimentary ? 'complimentary' : 'desk_sale',
          promotional: complimentary,
          sourceRef: await saleRef(tx, staff, input.basis, key),
          reason: input.basis.type === 'complimentary' ? input.basis.reason : undefined,
        });
      } else {
        const r = reservations();
        if (input.kind === 'link') {
          const m = (await r.membership(tx, input.membershipRef, { lock: true })) ?? fail('NOT_FOUND');
          cardId = await cardForMembership(tx, actor, m, { origin: 'linked', locale: input.locale });
        } else {
          const product = (await r.products(tx)).find((p) => p.code === input.productCode) ?? fail('NOT_FOUND');
          const customer =
            'ref' in input.customer
              ? ((await r.customer(tx, input.customer.ref)) ?? fail('NOT_FOUND'))
              : await r.ensureCustomer(tx, input.customer);
          const sourceRef = await saleRef(tx, staff, input.basis, key);
          const m = await r.createMembership(tx, {
            customerRef: customer.ref,
            productCode: product.code,
            ...periodFor(input.startDate, product.validityDays),
            purchaseRef: sourceRef,
          });
          cardId = await cardForMembership(tx, actor, m, {
            origin: complimentary ? 'complimentary' : 'desk_sale',
            sourceRef,
            locale: input.locale,
            reason: input.basis.type === 'complimentary' ? input.basis.reason : undefined,
          });
        }
        if (input.sendEmail) await deliverMembership(tx, cardId, 'membership_ready', `ready:${cardId}`);
      }
      await audit(tx, actor, 'card.issue', cardId, { kind: input.kind, complimentary });
      const c = await one<{ public_number: string }>(tx, 'select public_number from cards.cards where id = $1', [
        cardId,
      ]);
      return { cardId, number: c.public_number };
    }),
  );
}

type Basis = { type: 'sale'; reference: string } | { type: 'complimentary'; reason: string };
/** Takes the sale reference for good. A second use, for a card or a renewal, is refused by the primary key. */
async function saleRef(tx: Tx, staff: StaffSession, basis: Basis, key: string): Promise<string> {
  if (basis.type === 'complimentary') return `complimentary:${key}`;
  const ref = `sale:${basis.reference.toUpperCase()}`;
  const taken = await tx.query(
    'insert into cards.sale_references (reference, used_by) values ($1,$2) on conflict do nothing',
    [ref, staff.staffId],
  );
  if (!taken.rowCount) fail('ALREADY_ISSUED', { reason: 'reference' });
  return ref;
}

export async function deliverMembership(
  tx: Tx,
  cardId: string,
  kind: 'membership_ready' | 'replacement' | 'add_link',
  key: string,
) {
  const c = await one<{ customer_ref: string; locale: Lang }>(
    tx,
    'select customer_ref, locale from cards.cards where id = $1',
    [cardId],
  );
  const customer = (await reservations().customer(tx, c.customer_ref)) ?? fail('NOT_FOUND');
  await scheduleDelivery(tx, { kind, cardId, key, to: customer.email, locale: c.locale });
}

export interface NewGift {
  amountCents: number;
  design: GiftDesign;
  recipientName: string;
  recipientEmail: string;
  senderName?: string | null;
  message?: string | null;
  locale: Lang;
  origin: 'desk_sale' | 'online_sale' | 'complimentary';
  promotional: boolean;
  sourceRef: string;
  reason?: string;
  orderId?: string;
  deliverAt?: Date | null;
}
/** Creates one unclaimed gift, its opening ledger entry and its single delivery, all in the caller's transaction. */
export async function createGift(tx: Tx, actor: Actor, g: NewGift): Promise<string> {
  const days = env().GIFT_VALID_DAYS;
  const today = localDate(new Date());
  const product: ProductSnapshot = { code: 'gift', name: GIFT_NAME, theme: g.design };
  const { id } = await one<{ id: string }>(
    tx,
    `insert into cards.cards (public_number, type, state, origin, source_ref, product, locale, valid_from, valid_until)
     values ('GC-' || lpad(nextval('cards.gift_number_seq')::text, 6, '0'), 'gift', 'unclaimed', $1,$2,$3,$4, now(), $5) returning id`,
    [g.origin, g.sourceRef, JSON.stringify(product), g.locale, days ? dayEndExclusive(addDays(today, days)) : null],
  );
  await tx.query(
    'insert into cards.gift_accounts (card_id, original_cents, balance_cents, promotional) values ($1,$2,$2,$3)',
    [id, g.amountCents, g.promotional],
  );
  await tx.query(
    `insert into cards.gift_claims (card_id, recipient_name, recipient_email, sender_name, message, design)
     values ($1,$2,lower($3),$4,$5,$6)`,
    [id, g.recipientName, g.recipientEmail, g.senderName ?? null, g.message || null, g.design],
  );
  await record(tx, actor, {
    card_id: id,
    kind: 'issue',
    unit: 'eur_cent',
    delta: g.amountCents,
    balance_after: g.amountCents,
    order_id: g.orderId,
    external_ref: g.sourceRef,
    reason: g.reason,
    details: { origin: g.origin, promotional: g.promotional },
  });
  await scheduleDelivery(tx, {
    kind: 'gift',
    cardId: id,
    orderId: g.orderId,
    key: `gift:${id}:1`,
    to: g.recipientEmail,
    locale: g.locale,
    at: g.deliverAt ?? undefined,
  });
  return id;
}

export const renewInput = z.object({
  startDate: dateText,
  basis: z.discriminatedUnion('type', [
    z.object({ type: z.literal('sale'), reference: lineText(80) }),
    z.object({ type: z.literal('complimentary'), reason: lineText(200) }),
  ]),
});
/** Adds a period to the same membership. The card, member number and installed pass stay the same. */
export async function renewMembership(
  staff: StaffSession,
  cardId: string,
  input: z.infer<typeof renewInput>,
  key: string,
) {
  requirePermission(staff, 'cards.renew');
  if (input.basis.type === 'complimentary') requirePermission(staff, 'cards.complimentary');
  const actor = staffActor(staff);
  return transaction((tx) =>
    once(tx, `renew:${staff.staffId}`, key, { cardId, ...input }, async () => {
      const c = await one<{ type: string; state: string; entitlement_ref: string }>(
        tx,
        'select type, state, entitlement_ref from cards.cards where id = $1 for update',
        [cardId],
      );
      if (c.type !== 'membership' || c.state === 'void') fail('BAD_REQUEST');
      const m = (await reservations().membership(tx, c.entitlement_ref, { lock: true })) ?? fail('NOT_FOUND');
      const period = periodFor(input.startDate, m.product.validityDays);
      const clash = m.periods.filter((p) => p.startsAt < period.endsAt && period.startsAt < p.endsAt);
      const blocked = clash.filter((p) => !(env().RENEW_WHEN_EXHAUSTED && p.visitsLeft === 0));
      if (blocked.length) {
        const end = new Date(Math.max(...blocked.map((p) => p.endsAt.getTime())));
        fail('OVERLAPPING_PERIOD', { earliestStart: localDate(end), visitsLeft: m.current.visitsLeft });
      }
      const requestRef = await saleRef(tx, staff, input.basis, key);
      const after = await reservations().addPeriod(tx, { membershipRef: m.ref, ...period, requestRef });
      const op = await record(tx, actor, {
        card_id: cardId,
        kind: 'renew',
        unit: 'visit',
        delta: m.product.visits,
        balance_after: after.current.visitsLeft,
        external_ref: requestRef,
        reason: input.basis.type === 'complimentary' ? input.basis.reason : undefined,
        details: { startsAt: period.startsAt, endsAt: period.endsAt },
      });
      await refreshAt(tx, cardId, period.startsAt);
      await audit(tx, actor, 'card.renew', cardId, { receipt: op.receipt });
      await changed(tx, cardId);
      return { cardId, receipt: op.receipt, startsAt: period.startsAt, endsAt: period.endsAt };
    }),
  );
}
