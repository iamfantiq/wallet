import { z } from 'zod';
import { env } from '@/config/env';
import { fail } from '@/lib/errors';
import { many, maybe, one, transaction, type Tx } from '../db';
import { reservations } from '../reservations';
import { requirePermission, type CustomerSession, type StaffSession } from '../auth/sessions';
import { cancelDeliveries, releaseDeliveries, scheduleDelivery } from './deliveries';
import { issueCredential } from './credentials';
import { deliverMembership, emailText, lineText, staffActor } from './issue';
import { audit, changed, moveGiftBalance, once, record, type Actor, type Operation } from './ledger';
import { loadCard, type HoldKind } from './model';

export const actionInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('suspend'), reason: lineText(200) }),
  z.object({ action: z.literal('resume'), holdId: z.uuid(), reason: lineText(200) }),
  z.object({ action: z.literal('replace'), reason: lineText(200) }),
  z.object({ action: z.literal('resend'), newEmail: emailText.optional() }),
  z.object({ action: z.literal('adjust'), deltaCents: z.number().int(), reason: lineText(200) }),
]);

export async function placeHold(tx: Tx, cardId: string, kind: HoldKind, reason: string, by: string): Promise<boolean> {
  const r = await tx.query(
    `insert into cards.holds (card_id, kind, reason, placed_by) values ($1,$2,$3,$4)
     on conflict (card_id, kind) where resolved_at is null do nothing`,
    [cardId, kind, reason, by],
  );
  return !!r.rowCount;
}

export async function cardAction(staff: StaffSession, cardId: string, input: z.infer<typeof actionInput>, key: string) {
  const need = {
    suspend: 'cards.suspend',
    resume: 'cards.suspend',
    replace: 'cards.replace',
    resend: 'cards.resend',
    adjust: 'cards.adjust',
  } as const;
  requirePermission(staff, need[input.action]);
  const actor = staffActor(staff);
  return transaction((tx) =>
    once(tx, `action:${staff.staffId}`, key, { cardId, ...input }, async () => {
      const c = await loadCard(tx, cardId, { lock: true });
      if (c.row.state === 'void') fail('VOID');
      switch (input.action) {
        case 'suspend':
          if (!(await placeHold(tx, cardId, 'staff', input.reason, staff.staffId))) fail('FROZEN');
          break;
        case 'resume': {
          const hold = c.holds.find((h) => h.id === input.holdId) ?? fail('NOT_FOUND');
          if (hold.kind === 'refund_review' || hold.kind === 'dispute') requirePermission(staff, 'cards.refund');
          await tx.query(
            'update cards.holds set resolved_by = $2, resolved_at = now(), resolution = $3 where id = $1',
            [hold.id, staff.staffId, input.reason],
          );
          if (c.holds.length === 1) await releaseDeliveries(tx, cardId);
          break;
        }
        case 'replace':
          await replaceCredential(tx, cardId, input.reason);
          return finish();
        case 'resend':
          await resend(tx, cardId, input.newEmail, key);
          break;
        case 'adjust': {
          // Visits belong to the booking system and are corrected there.
          if (c.row.type !== 'gift' || !input.deltaCents) fail('BAD_REQUEST');
          const after = c.left + input.deltaCents;
          if (after < 0 || after > c.total) fail('INSUFFICIENT_BALANCE', { left: c.left, original: c.total });
          await moveGiftBalance(tx, cardId, input.deltaCents);
          await record(tx, actor, {
            card_id: cardId,
            kind: 'adjustment',
            unit: 'eur_cent',
            delta: input.deltaCents,
            balance_after: after,
            reason: input.reason,
          });
        }
      }
      if (input.action !== 'resend') await changed(tx, cardId);
      return finish();

      async function finish() {
        await audit(tx, actor, `card.${input.action}`, cardId, 'reason' in input ? { reason: input.reason } : {});
        return { ok: true };
      }
    }),
  );
}

/**
 * The old QR stops working in this transaction. Its wallet passes are retired and re-rendered without a
 * barcode; a new pass is only created when the verified owner asks for it, so no old device can get it.
 */
async function replaceCredential(tx: Tx, cardId: string, reason: string) {
  const c = await loadCard(tx, cardId);
  if (c.row.state !== 'active') fail('UNCLAIMED');
  await tx.query(
    'update cards.credentials set revoked_at = now(), revoked_reason = $2 where card_id = $1 and revoked_at is null',
    [cardId, reason],
  );
  const retired = await many<{ id: string }>(
    tx,
    'update cards.wallet_passes set retired_at = now() where card_id = $1 and retired_at is null returning id',
    [cardId],
  );
  const next = await issueCredential(tx, cardId);
  await deliverMembership(tx, cardId, 'replacement', `replacement:${next.id}`);
  await changed(
    tx,
    cardId,
    retired.map((r) => r.id),
  );
}

async function resend(tx: Tx, cardId: string, newEmail: string | undefined, key: string) {
  const c = await loadCard(tx, cardId);
  if (c.row.state === 'active') {
    if (newEmail) fail('BAD_REQUEST', { reason: 'already_claimed' });
    return deliverMembership(tx, cardId, 'add_link', `add:${key}`);
  }
  await resendGift(tx, cardId, key, newEmail);
}
export async function resendGift(tx: Tx, cardId: string, key: string, newEmail?: string) {
  // The previous link stops working now; the new one is created when the message is sent.
  const claim = await one<{ recipient_email: string }>(
    tx,
    `update cards.gift_claims set token_digest = null, token_expires_at = null, recipient_email = coalesce($2, recipient_email)
     where card_id = $1 and claimed_at is null returning recipient_email`,
    [cardId, newEmail ?? null],
  );
  const c = await one<{ locale: 'lv' | 'en'; order_id: string | null; scheduled: Date | null }>(
    tx,
    `select c.locale, o.id as order_id,
       (select max(scheduled_at) from cards.deliveries d where d.card_id = c.id and d.state = 'scheduled') as scheduled
     from cards.cards c left join cards.orders o on o.card_id = c.id where c.id = $1`,
    [cardId],
  );
  await cancelDeliveries(tx, cardId);
  // Resending before the chosen date must not spoil the surprise.
  const at = c.scheduled && c.scheduled > new Date() ? c.scheduled : undefined;
  await scheduleDelivery(tx, {
    kind: 'gift',
    cardId,
    orderId: c.order_id ?? undefined,
    key: `gift:${cardId}:${key}`,
    to: claim.recipient_email,
    locale: c.locale,
    at,
  });
}

export async function reportLost(s: CustomerSession, cardId: string) {
  await transaction(async (tx) => {
    const c = await loadCard(tx, cardId, { lock: true });
    if (c.row.customer_ref !== s.customerRef || c.row.state !== 'active') fail('NOT_FOUND');
    if (await placeHold(tx, cardId, 'reported_lost', 'Reported lost by the owner', `customer:${s.customerRef}`)) {
      await audit(tx, { kind: 'customer', id: s.customerRef }, 'card.report_lost', cardId);
      await changed(tx, cardId);
    }
  });
}

export const reverseInput = z.object({ reason: lineText(200) });
export async function reverseOperation(
  staff: StaffSession,
  operationId: string,
  input: z.infer<typeof reverseInput>,
  key: string,
) {
  requirePermission(staff, 'cards.reverse');
  const actor = staffActor(staff);
  return transaction((tx) =>
    once(tx, `reverse:${staff.staffId}`, key, { operationId, ...input }, async () => {
      const op =
        (await maybe<Operation>(tx, 'select * from cards.operations where id = $1', [operationId])) ??
        fail('NOT_FOUND');
      if (!['visit', 'check_in', 'gift'].includes(op.kind)) fail('BAD_REQUEST', { reason: 'not_reversible' });
      const c = await loadCard(tx, op.card_id, { lock: true });
      if (await maybe(tx, 'select 1 from cards.operations where reverses_id = $1', [op.id])) fail('ALREADY_REVERSED');
      if (c.row.state === 'void') fail('VOID');

      let after = c.left;
      if (op.kind === 'visit') {
        const usageRef = op.booking_ref ?? `desk:${op.sale_id}`;
        const back = await reservations().restoreVisit(tx, { membershipRef: c.row.entitlement_ref!, usageRef });
        // A cancellation in the booking system may have returned this visit already.
        if (!back.restored) fail('ALREADY_REVERSED', { reason: 'restored_by_booking_system' });
        after = back.visitsLeft;
      } else if (op.kind === 'gift') {
        after = await moveGiftBalance(tx, c.row.id, -op.delta);
        if (op.booking_ref) await reservations().reversePayment(tx, op.id);
        else
          await tx.query('update cards.desk_sales set gift_paid_cents = gift_paid_cents + $2 where id = $1', [
            op.sale_id,
            op.delta,
          ]);
      }
      if (op.kind !== 'gift') {
        if (op.booking_ref) await reservations().undoCheckIn(tx, op.booking_ref);
        else await tx.query('update cards.desk_sales set used_at = null where id = $1', [op.sale_id]);
      }
      const rev = await record(tx, actor, {
        card_id: c.row.id,
        kind: 'reversal',
        unit: c.unit,
        // The amount put back, not the change in the visible number: the visit may belong to an earlier period.
        delta: -op.delta,
        balance_after: after,
        booking_ref: op.booking_ref,
        sale_id: op.sale_id,
        reverses_id: op.id,
        reason: input.reason,
      });
      await audit(tx, actor, 'card.reverse', c.row.id, { receipt: rev.receipt, reverses: op.receipt });
      await changed(tx, c.row.id);
      return { operationId: rev.id, receipt: rev.receipt, restored: -op.delta, unit: c.unit, after };
    }),
  );
}

/** Used by payment events. Voids an unused gift completely and stops anything still on its way out. */
export async function voidGift(tx: Tx, cardId: string, actor: Actor, reason: string, orderId: string) {
  const c = await loadCard(tx, cardId, { lock: true });
  if (c.row.state === 'void') return;
  if (c.left > 0) await moveGiftBalance(tx, cardId, -c.left);
  await record(tx, actor, {
    card_id: cardId,
    kind: 'void',
    unit: 'eur_cent',
    delta: -c.left,
    balance_after: 0,
    order_id: orderId,
    reason,
  });
  await tx.query(`update cards.cards set state = 'void' where id = $1`, [cardId]);
  await tx.query(
    'update cards.credentials set revoked_at = now(), revoked_reason = $2 where card_id = $1 and revoked_at is null',
    [cardId, reason],
  );
  await tx.query('update cards.gift_claims set token_digest = null, token_expires_at = null where card_id = $1', [
    cardId,
  ]);
  const retired = await many<{ id: string }>(
    tx,
    'update cards.wallet_passes set retired_at = now() where card_id = $1 and retired_at is null returning id',
    [cardId],
  );
  await cancelDeliveries(tx, cardId);
  await audit(tx, actor, 'card.void', cardId, { reason });
  await changed(
    tx,
    cardId,
    retired.map((r) => r.id),
  );
}
