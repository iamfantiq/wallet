import { fail } from '@/lib/errors';
import { many, maybe, one, type Tx } from '../db';
import { reservations } from '../reservations';
import type { Lang, Product } from '../ports/reservations';

export type CardType = 'membership' | 'gift';
export type Unit = 'visit' | 'eur_cent';
/** Derived, never stored: the reason a card can or cannot be used right now. */
export type CardStatus = 'active' | 'unclaimed' | 'frozen' | 'expired' | 'not_started' | 'exhausted' | 'void';
export type HoldKind = 'staff' | 'reported_lost' | 'refund_review' | 'dispute';

export interface ProductSnapshot {
  code: string;
  name: Record<Lang, string>;
  theme: 'silver' | 'platinum' | 'black' | 'orange' | 'night' | 'court';
  minutes?: number;
  courts?: ('M' | 'XL')[];
}
export interface CardRow {
  id: string;
  public_number: string;
  type: CardType;
  customer_ref: string | null;
  entitlement_ref: string | null;
  state: 'unclaimed' | 'active' | 'void';
  origin: 'linked' | 'desk_sale' | 'online_sale' | 'complimentary';
  source_ref: string | null;
  product: ProductSnapshot;
  locale: Lang;
  valid_from: Date | null;
  valid_until: Date | null;
  version: number;
  created_at: Date;
}
export interface Hold {
  id: string;
  kind: HoldKind;
  reason: string;
  placed_by: string;
  placed_at: Date;
}
export interface Credential {
  id: string;
  card_id: string;
  generation: number;
  token_sealed: string;
  revoked_at: Date | null;
}
export interface Card {
  row: CardRow;
  holds: Hold[];
  credential: Credential | null;
  unit: Unit;
  left: number;
  total: number;
  validFrom: Date | null;
  validUntil: Date | null;
  status: CardStatus;
  memberNumber: string | null;
  /** Upcoming paid-for period, shown so a renewal is visible before it starts. */
  next: { startsAt: Date; endsAt: Date; visits: number } | null;
}

export const toSnapshot = (p: Product): ProductSnapshot => ({
  code: p.code,
  name: p.name,
  theme: p.theme,
  minutes: p.minutes,
  courts: p.courts,
});

/**
 * Lock order everywhere: card, then membership, then booking or desk sale, then the update counter.
 * With `lock`, everything read here stays true until the transaction ends.
 */
export async function loadCard(tx: Tx, id: string, opts: { lock?: boolean } = {}): Promise<Card> {
  const row = await maybe<CardRow>(tx, `select * from cards.cards where id = $1 ${opts.lock ? 'for update' : ''}`, [
    id,
  ]);
  if (!row) return fail('NOT_FOUND');
  const holds = await many<Hold>(
    tx,
    'select id, kind, reason, placed_by, placed_at from cards.holds where card_id = $1 and resolved_at is null order by placed_at',
    [id],
  );
  const credential =
    (await maybe<Credential>(tx, 'select * from cards.credentials where card_id = $1 and revoked_at is null', [id])) ??
    null;

  let left: number, total: number;
  let validFrom = row.valid_from;
  let validUntil = row.valid_until;
  let next: Card['next'] = null;
  let memberNumber: string | null = null;
  if (row.type === 'membership') {
    const m = await reservations().membership(tx, row.entitlement_ref!, opts);
    if (!m) return fail('INTEGRATION_UNAVAILABLE');
    left = m.current.visitsLeft;
    total = m.current.visitsTotal;
    validFrom = m.current.startsAt;
    validUntil = m.current.endsAt;
    const upcoming = m.periods.find((p) => p.startsAt > new Date() && p !== m.current);
    if (upcoming) next = { startsAt: upcoming.startsAt, endsAt: upcoming.endsAt, visits: upcoming.visitsTotal };
    memberNumber = (
      await one<{ member_number: string }>(tx, 'select member_number from cards.members where customer_ref = $1', [
        row.customer_ref,
      ])
    ).member_number;
  } else {
    const g = await one<{ balance_cents: number; original_cents: number }>(
      tx,
      `select balance_cents, original_cents from cards.gift_accounts where card_id = $1 ${opts.lock ? 'for update' : ''}`,
      [id],
    );
    left = g.balance_cents;
    total = g.original_cents;
  }
  const card: Omit<Card, 'status'> = {
    row,
    holds,
    credential,
    unit: row.type === 'membership' ? 'visit' : 'eur_cent',
    left,
    total,
    validFrom,
    validUntil,
    memberNumber,
    next,
  };
  return { ...card, status: statusOf(card) };
}

function statusOf(c: Omit<Card, 'status'>, now = new Date()): CardStatus {
  if (c.row.state === 'void') return 'void';
  if (c.holds.length) return 'frozen';
  if (c.row.state === 'unclaimed') return 'unclaimed';
  if (c.validUntil && c.validUntil <= now) return 'expired';
  if (c.validFrom && c.validFrom > now) return 'not_started';
  if (c.left === 0) return 'exhausted';
  return 'active';
}

/** Refuses with the precise reason. Exhausted is allowed through for check-ins that take nothing. */
export function assertUsable(c: Card, opts: { allowExhausted?: boolean } = {}) {
  switch (c.status) {
    case 'active':
      return;
    case 'exhausted':
      if (opts.allowExhausted) return;
      return fail('INSUFFICIENT_BALANCE', { left: 0 });
    case 'void':
      return fail('VOID');
    case 'frozen':
      return fail('FROZEN');
    case 'unclaimed':
      return fail('UNCLAIMED');
    case 'expired':
      return fail('EXPIRED');
    case 'not_started':
      return fail('NOT_STARTED');
  }
}
