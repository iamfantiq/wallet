import { z } from 'zod';
import { env } from '@/config/env';
import { keyedDigest, randomCode } from '@/lib/crypto';
import { AppError, fail } from '@/lib/errors';
import { dayStart, addDays, localDate } from '@/lib/time';
import { many, maybe, one, pool, transaction, type Tx } from '../db';
import { limit } from '../rate-limit';
import { reservations } from '../reservations';
import { mailer } from '../providers/mail';
import { ownerCodeMail } from '../mail/templates';
import { requirePermission, type CustomerSession, type StaffSession } from '../auth/sessions';
import type { Booking, Court } from '../ports/reservations';
import { cardIdForQr } from './credentials';
import { lineText, staffActor } from './issue';
import { audit, changed, moveGiftBalance, once, record } from './ledger';
import { assertUsable, loadCard, type Card } from './model';

const CONFIRM_SECONDS = 180;
export type OwnerCheck = 'named_person' | 'booking_owner' | 'email_code' | 'account_code';
export type RedeemAction = 'visit' | 'check_in' | 'gift';

export interface DeskSale {
  id: string;
  reference: string;
  kind: 'visit' | 'sale';
  venue_id: string;
  customer_ref: string | null;
  description: string;
  court: Court | null;
  minutes: number | null;
  amount_cents: number;
  gift_paid_cents: number;
  used_at: Date | null;
}

/** How staff got to the card. A scan proves possession; a lookup proves nothing and needs a code. */
export const cardSource = z.union([z.object({ qr: z.string().max(200) }), z.object({ cardId: z.uuid() })]);
type CardSource = z.infer<typeof cardSource>;
async function resolveSource(tx: Tx, s: CardSource): Promise<string> {
  return 'qr' in s ? cardIdForQr(tx, s.qr) : s.cardId;
}

const maskName = (n: string) =>
  n
    .split(/\s+/)
    .map((w, i) => (i === 0 ? w : `${[...w][0]}.`))
    .join(' ');
export const maskEmail = (e: string) => {
  const [a, d] = e.split('@') as [string, string];
  return `${a.slice(0, 1)}•••@${d}`;
};

/** Why a visit cannot be settled against this booking, or null when it can. */
function visitProblem(c: Card, b: Pick<Booking, 'court' | 'minutes' | 'kind' | 'xlOfferedToPro'>): AppError | null {
  const p = c.row.product;
  // Group training has its own credit and surcharge. Those rules are not known here, so nothing is settled.
  if (b.kind === 'group_training') return new AppError('NEEDS_REVIEW', { reason: 'group_training' });
  if (!p.courts?.includes(b.court)) return new AppError('WRONG_COURT', { covers: p.courts, booked: b.court });
  if (b.court === 'XL' && p.courts.includes('M') && !b.xlOfferedToPro)
    return new AppError('NEEDS_REVIEW', { reason: 'xl_availability' });
  if (b.minutes > (p.minutes ?? 0)) return new AppError('WRONG_DURATION', { covers: p.minutes, booked: b.minutes });
  return null;
}

/** The one place that decides what a booking allows. Used for the preview and again under lock. */
function bookingAction(
  c: Card,
  b: Booking,
  want: 'visit' | 'gift',
  venues: string[],
): { action: RedeemAction; due: number } {
  if (!venues.includes(b.venueId)) fail('WRONG_VENUE');
  if (b.state !== 'confirmed') fail('NOT_ALLOWED_NOW', { reason: 'cancelled' });
  const due = b.visitTakenFrom ? 0 : b.priceCents - b.paidCents;
  if (want === 'gift') {
    if (due <= 0) fail('NOT_ALLOWED_NOW', { reason: 'nothing_due' });
    return { action: 'gift', due };
  }
  if (b.customerRef !== c.row.customer_ref) fail('WRONG_MEMBER');
  if (b.checkedInAt) fail('ALREADY_CHECKED_IN', { at: b.checkedInAt });
  if (localDate(b.startsAt) !== localDate(new Date())) fail('NOT_ALLOWED_NOW', { reason: 'other_day' });
  if (b.visitTakenFrom) {
    if (b.visitTakenFrom !== c.row.entitlement_ref) fail('NOT_ALLOWED_NOW', { reason: 'other_card' });
    return { action: 'check_in', due: 0 };
  }
  const problem = visitProblem(c, b);
  if (problem) throw problem;
  if (b.paidCents > 0) fail('NEEDS_REVIEW', { reason: 'already_paid' });
  return { action: 'visit', due: 0 };
}

export function cardFacts(c: Card) {
  return {
    id: c.row.id,
    number: c.row.public_number,
    memberNumber: c.memberNumber,
    type: c.row.type,
    product: c.row.product,
    status: c.status,
    unit: c.unit,
    left: c.left,
    total: c.total,
    validFrom: c.validFrom,
    validUntil: c.validUntil,
    next: c.next,
    version: c.row.version,
  };
}

/** Read-only. Scanning any number of times changes nothing. */
export async function inspect(staff: StaffSession, source: CardSource) {
  requirePermission(staff, 'cards.redeem');
  await limit(`inspect:${staff.staffId}`, 120, 60);
  return transaction(async (tx) => {
    const c = await loadCard(tx, await resolveSource(tx, source));
    const owner = c.row.customer_ref ? await reservations().customer(tx, c.row.customer_ref) : null;
    const today = localDate(new Date());
    const from = dayStart(today);
    const to = dayStart(addDays(today, 1));
    const bookings = c.row.customer_ref ? await reservations().bookingsFor(tx, c.row.customer_ref, from, to) : [];
    const want = c.row.type === 'gift' ? 'gift' : 'visit';
    return {
      card: cardFacts(c),
      owner: owner && { name: maskName(owner.name), email: maskEmail(owner.email) },
      // For a membership staff compare the full name with the person, so it is shown for a scanned card only.
      nameToCheck: owner && 'qr' in source && c.row.type === 'membership' ? owner.name : null,
      scanned: 'qr' in source,
      paused: env().CARDS_REDEMPTION_PAUSED,
      bookings: bookings
        .filter((b) => staff.venueIds.includes(b.venueId) && b.state === 'confirmed')
        .map((b) => {
          const base = {
            ref: b.ref,
            courtName: b.courtName,
            court: b.court,
            startsAt: b.startsAt,
            minutes: b.minutes,
            dueCents: b.visitTakenFrom ? 0 : b.priceCents - b.paidCents,
          };
          try {
            const a = bookingAction(c, b, want, staff.venueIds);
            return { ...base, action: a.action, problem: null };
          } catch (e) {
            if (!(e instanceof AppError)) throw e;
            return { ...base, action: null, problem: { code: e.code, details: e.details } };
          }
        }),
    };
  });
}

export const deskSaleInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('visit'),
    cardId: z.uuid(),
    court: z.enum(['M', 'XL', '3X3']),
    minutes: z.number().int().min(30).max(240),
  }),
  z.object({
    kind: z.literal('sale'),
    description: lineText(120),
    amountCents: z.number().int().min(1).max(500_000),
  }),
]);
/** Gives a walk-in visit or a counter sale its own reference before anything can be debited. */
export async function createDeskSale(staff: StaffSession, input: z.infer<typeof deskSaleInput>, key: string) {
  requirePermission(staff, 'cards.redeem');
  return transaction((tx) =>
    once(tx, `desk:${staff.staffId}`, key, input, async () => {
      const customerRef = input.kind === 'visit' ? (await loadCard(tx, input.cardId)).row.customer_ref : null;
      const s = await one<DeskSale>(
        tx,
        `insert into cards.desk_sales (reference, kind, venue_id, customer_ref, description, court, minutes, amount_cents, created_by)
         values ('S-' || lpad(nextval('cards.sale_number_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [
          input.kind,
          env().ARENA_VENUE_ID,
          customerRef,
          input.kind === 'visit' ? 'Walk-in visit' : input.description,
          input.kind === 'visit' ? input.court : null,
          input.kind === 'visit' ? input.minutes : null,
          input.kind === 'sale' ? input.amountCents : 0,
          staff.staffId,
        ],
      );
      return { saleId: s.id, reference: s.reference };
    }),
  );
}

function saleAction(c: Card, s: DeskSale, venues: string[]): { action: RedeemAction; due: number } {
  if (!venues.includes(s.venue_id)) fail('WRONG_VENUE');
  if (s.kind === 'visit') {
    if (c.row.type !== 'membership') fail('BAD_REQUEST');
    if (s.customer_ref !== c.row.customer_ref) fail('WRONG_MEMBER');
    if (s.used_at) fail('ALREADY_CHECKED_IN', { at: s.used_at });
    const problem = visitProblem(c, { court: s.court!, minutes: s.minutes!, kind: 'court', xlOfferedToPro: false });
    if (problem) throw problem;
    return { action: 'visit', due: 0 };
  }
  if (c.row.type !== 'gift') fail('BAD_REQUEST');
  const due = s.amount_cents - s.gift_paid_cents;
  if (due <= 0) fail('NOT_ALLOWED_NOW', { reason: 'nothing_due' });
  return { action: 'gift', due };
}

async function target(
  tx: Tx,
  c: Card,
  t: { bookingRef?: string | null; saleId?: string | null },
  staff: StaffSession,
  lock: boolean,
) {
  if (t.bookingRef) {
    const b = (await reservations().booking(tx, t.bookingRef, { lock })) ?? fail('NOT_FOUND');
    return { booking: b, sale: null, ...bookingAction(c, b, c.row.type === 'gift' ? 'gift' : 'visit', staff.venueIds) };
  }
  const s =
    (await maybe<DeskSale>(tx, `select * from cards.desk_sales where id = $1 ${lock ? 'for update' : ''}`, [
      t.saleId,
    ])) ?? fail('NOT_FOUND');
  return { booking: null, sale: s, ...saleAction(c, s, staff.venueIds) };
}

export const prepareInput = z.object({
  source: cardSource,
  target: z.union([z.object({ bookingRef: z.string().min(1).max(100) }), z.object({ saleId: z.uuid() })]),
  amountCents: z.number().int().positive().optional(),
  owner: z.union([z.object({ personMatches: z.literal(true) }), z.object({ code: z.string().regex(/^\d{6}$/) })]),
});
/** Builds one short-lived confirmation for one exact action. Still no change in value. */
export async function prepare(staff: StaffSession, input: z.infer<typeof prepareInput>) {
  requirePermission(staff, 'cards.redeem');
  if (env().CARDS_REDEMPTION_PAUSED) fail('REDEMPTION_PAUSED');
  await limit(`prepare:${staff.staffId}`, 60, 60);

  const cardId = await transaction((tx) => resolveSource(tx, input.source));
  // Checked first, in its own transaction, so a wrong guess is counted even though the request fails.
  const codeSource = 'code' in input.owner ? await takeOwnerCode(cardId, input.owner.code) : null;

  return transaction(async (tx) => {
    const c = await loadCard(tx, cardId);
    if (!c.credential) fail(c.row.state === 'void' ? 'VOID' : 'UNCLAIMED');
    if (c.row.state === 'void' || c.status === 'frozen') assertUsable(c);
    const t = await target(
      tx,
      c,
      'bookingRef' in input.target ? input.target : { saleId: input.target.saleId },
      staff,
      false,
    );
    assertUsable(c, { allowExhausted: t.action === 'check_in' });

    let check: OwnerCheck;
    if (codeSource) check = codeSource === 'email' ? 'email_code' : 'account_code';
    else if (!('qr' in input.source)) return fail('OWNER_CHECK_REQUIRED', { reason: 'lookup' });
    else if (c.row.type === 'membership') check = 'named_person';
    // A scanned gift alone is not enough: the QR may be a copy. The booking must be the owner's own.
    else if (t.booking && t.booking.customerRef === c.row.customer_ref) check = 'booking_owner';
    else return fail('OWNER_CHECK_REQUIRED', { reason: 'gift' });

    const amount = t.action === 'gift' ? (input.amountCents ?? fail('BAD_REQUEST', { field: 'amountCents' })) : null;
    if (amount !== null) assertAmount(amount, c.left, t.due);
    const row = await one<{ id: string; expires_at: Date }>(
      tx,
      `insert into cards.confirmations (session_id, staff_id, card_id, card_version, credential_id, action, booking_ref, sale_id,
         amount_cents, balance_before, owner_check, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(secs => $12)) returning id, expires_at`,
      [
        staff.id,
        staff.staffId,
        cardId,
        c.row.version,
        c.credential!.id,
        t.action,
        t.booking?.ref ?? null,
        t.sale?.id ?? null,
        amount,
        c.left,
        check,
        CONFIRM_SECONDS,
      ],
    );
    const used = t.action === 'gift' ? amount! : t.action === 'visit' ? 1 : 0;
    return {
      confirmationId: row.id,
      expiresAt: row.expires_at,
      action: t.action,
      unit: c.unit,
      before: c.left,
      after: c.left - used,
      amountCents: amount,
      stillDueCents: t.action === 'gift' ? t.due - amount! : 0,
    };
  });
}
function assertAmount(amount: number, balance: number, due: number) {
  if (amount > balance) fail('INSUFFICIENT_BALANCE', { left: balance });
  if (amount > due) fail('AMOUNT_TOO_HIGH', { dueCents: due });
}

interface Confirmation {
  id: string;
  session_id: string;
  card_id: string;
  card_version: number;
  credential_id: string;
  action: RedeemAction;
  booking_ref: string | null;
  sale_id: string | null;
  amount_cents: number | null;
  balance_before: number;
  owner_check: OwnerCheck;
  expired: boolean;
  used_at: Date | null;
}
export interface Receipt {
  operationId: string;
  receipt: string;
  cardId: string;
  cardNumber: string;
  action: RedeemAction;
  unit: 'visit' | 'eur_cent';
  before: number;
  after: number;
  amountCents: number | null;
  bookingRef: string | null;
  saleReference: string | null;
  stillDueCents: number;
  at: string;
}

/**
 * The only path that debits a card. Everything the preview promised is checked again under lock, and the
 * debit, settlement, history, receipt, audit row and wallet update commit together or not at all.
 */
export async function redeem(staff: StaffSession, confirmationId: string, key: string) {
  requirePermission(staff, 'cards.redeem');
  if (env().CARDS_REDEMPTION_PAUSED) fail('REDEMPTION_PAUSED');
  const actor = staffActor(staff);
  return transaction((tx) =>
    once<Receipt>(tx, `redeem:${staff.staffId}`, key, { confirmationId }, async () => {
      const k = await maybe<Confirmation>(
        tx,
        'select *, expires_at <= now() as expired from cards.confirmations where id = $1 for update',
        [confirmationId],
      );
      if (!k || k.session_id !== staff.id) return fail('NOT_FOUND');
      if (k.used_at) fail('STALE_CONFIRMATION', { reason: 'used' });
      if (k.expired) fail('STALE_CONFIRMATION', { reason: 'expired' });

      const c = await loadCard(tx, k.card_id, { lock: true });
      if (c.credential?.id !== k.credential_id) fail('REVOKED');
      if (c.row.state === 'void' || c.status === 'frozen') assertUsable(c);
      // The booking is checked before the version, so a second desk hears "already checked in", not just "stale".
      const t = await target(tx, c, { bookingRef: k.booking_ref, saleId: k.sale_id }, staff, true);
      if (t.action !== k.action) fail('STALE_CONFIRMATION', { reason: 'booking_changed' });
      assertUsable(c, { allowExhausted: k.action === 'check_in' });
      if (k.action === 'gift') assertAmount(k.amount_cents!, c.left, t.due);
      if (c.row.version !== k.card_version || c.left !== k.balance_before) fail('STALE_CONFIRMATION', { left: c.left });

      let after = c.left;
      if (k.action === 'visit') {
        const usageRef = t.booking?.ref ?? `desk:${t.sale!.id}`;
        const used = await reservations().useVisit(tx, { membershipRef: c.row.entitlement_ref!, usageRef });
        if (!used.taken) fail('STALE_CONFIRMATION', { left: used.visitsLeft });
        after = used.visitsLeft;
      } else if (k.action === 'gift') after = await moveGiftBalance(tx, c.row.id, -k.amount_cents!);

      const op = await record(tx, actor, {
        card_id: c.row.id,
        kind: k.action,
        unit: c.unit,
        delta: after - c.left,
        balance_after: after,
        booking_ref: k.booking_ref,
        sale_id: k.sale_id,
        details: { ownerCheck: k.owner_check },
      });
      if (k.action === 'gift') {
        if (t.booking)
          await reservations().addPayment(tx, {
            bookingRef: t.booking.ref,
            amountCents: k.amount_cents!,
            settlementRef: op.id,
          });
        else
          await tx.query('update cards.desk_sales set gift_paid_cents = gift_paid_cents + $2 where id = $1', [
            k.sale_id,
            k.amount_cents,
          ]);
      } else if (t.booking) await reservations().checkIn(tx, t.booking.ref);
      else await tx.query('update cards.desk_sales set used_at = now() where id = $1', [k.sale_id]);

      await tx.query('update cards.confirmations set used_at = now() where id = $1', [k.id]);
      await audit(tx, actor, `card.${k.action}`, c.row.id, { receipt: op.receipt, ownerCheck: k.owner_check });
      await changed(tx, c.row.id);
      return {
        operationId: op.id,
        receipt: op.receipt,
        cardId: c.row.id,
        cardNumber: c.row.public_number,
        action: k.action,
        unit: c.unit,
        before: c.left,
        after,
        amountCents: k.amount_cents,
        bookingRef: k.booking_ref,
        saleReference: t.sale?.reference ?? null,
        stillDueCents: k.action === 'gift' ? t.due - k.amount_cents! : 0,
        at: op.created_at.toISOString(),
      };
    }),
  );
}

/** After a timeout the desk asks what happened to its key before it tries again. */
export async function redemptionByKey(staff: StaffSession, key: string): Promise<Receipt | null> {
  requirePermission(staff, 'cards.redeem');
  const r = await maybe<{ result: Receipt | null }>(
    pool(),
    'select result from cards.idempotency where scope = $1 and key = $2',
    [`redeem:${staff.staffId}`, key],
  );
  return r?.result ?? null;
}

async function storeOwnerCode(cardId: string, source: 'email' | 'account', minutes: number) {
  const code = randomCode();
  await transaction(async (tx) => {
    await tx.query(
      'update cards.owner_codes set used_at = now() where card_id = $1 and source = $2 and used_at is null',
      [cardId, source],
    );
    await tx.query(
      `insert into cards.owner_codes (card_id, source, code_digest, expires_at) values ($1,$2,$3, now() + make_interval(mins => $4))`,
      [cardId, source, keyedDigest('owner', `${cardId}:${code}`), minutes],
    );
  });
  return code;
}
/** Shown on the owner's signed-in card page, to be read out at the desk. */
export async function ownerCodeForAccount(s: CustomerSession, cardId: string) {
  await limit(`owner-code:${cardId}`, 10, 600);
  const mine = await maybe(
    pool(),
    `select 1 from cards.cards where id = $1 and customer_ref = $2 and state = 'active'`,
    [cardId, s.customerRef],
  );
  if (!mine) fail('NOT_FOUND');
  return { code: await storeOwnerCode(cardId, 'account', 3), minutes: 3 };
}
export async function sendOwnerCode(staff: StaffSession, cardId: string) {
  requirePermission(staff, 'cards.redeem');
  await limit(`owner-mail:${cardId}`, 3, 600);
  const c = await one<{ customer_ref: string | null; locale: 'lv' | 'en'; state: string }>(
    pool(),
    'select customer_ref, locale, state from cards.cards where id = $1',
    [cardId],
  ).catch(() => fail('NOT_FOUND'));
  if (c.state !== 'active') fail('UNCLAIMED');
  const owner = (await transaction((tx) => reservations().customer(tx, c.customer_ref!))) ?? fail('NOT_FOUND');
  await mailer().send({ to: owner.email, ...ownerCodeMail(c.locale, await storeOwnerCode(cardId, 'email', 10)) });
  return { sentTo: maskEmail(owner.email) };
}
async function takeOwnerCode(cardId: string, code: string): Promise<'email' | 'account'> {
  await limit(`owner-try:${cardId}`, 10, 600);
  const hit = await maybe<{ source: 'email' | 'account' }>(
    pool(),
    `update cards.owner_codes set used_at = now()
     where card_id = $1 and code_digest = $2 and used_at is null and expires_at > now() returning source`,
    [cardId, keyedDigest('owner', `${cardId}:${code}`)],
  );
  return hit?.source ?? fail('OWNER_CHECK_REQUIRED', { reason: 'code' });
}

/** Receipts and history for one card, newest first. */
export async function operationsOf(tx: Tx, cardId: string, limitRows = 50) {
  return many<{
    id: string;
    receipt: string;
    kind: string;
    unit: string;
    delta: number;
    balance_after: number;
    booking_ref: string | null;
    sale_reference: string | null;
    reverses_id: string | null;
    reversed: boolean;
    staff_name: string | null;
    actor_kind: string;
    reason: string | null;
    created_at: Date;
  }>(
    tx,
    `select o.id, o.receipt, o.kind, o.unit, o.delta, o.balance_after, o.booking_ref, s.reference as sale_reference, o.reverses_id,
       exists (select 1 from cards.operations r where r.reverses_id = o.id) as reversed,
       st.name as staff_name, o.actor_kind, o.reason, o.created_at
     from cards.operations o
     left join cards.desk_sales s on s.id = o.sale_id
     left join cards.staff st on o.actor_kind = 'staff' and st.id::text = o.actor_id
     where o.card_id = $1 order by o.seq desc limit $2`,
    [cardId, limitRows],
  );
}
