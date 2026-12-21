import { fingerprint } from '@/lib/crypto';
import { fail } from '@/lib/errors';
import { maybe, one, type Tx } from '../db';
import type { CardRow, Unit } from './model';

export interface Actor {
  kind: 'staff' | 'customer' | 'system';
  id: string;
}
export const SYSTEM: Actor = { kind: 'system', id: 'cards' };

export interface Operation {
  id: string;
  receipt: string;
  card_id: string;
  kind: 'issue' | 'renew' | 'visit' | 'check_in' | 'gift' | 'reversal' | 'adjustment' | 'void';
  unit: Unit;
  delta: number;
  balance_after: number;
  booking_ref: string | null;
  sale_id: string | null;
  order_id: string | null;
  external_ref: string | null;
  reverses_id: string | null;
  actor_kind: string;
  actor_id: string;
  reason: string | null;
  details: Record<string, unknown>;
  created_at: Date;
}
type NewOperation = Pick<Operation, 'card_id' | 'kind' | 'unit' | 'delta' | 'balance_after'> &
  Partial<
    Pick<Operation, 'booking_ref' | 'sale_id' | 'order_id' | 'external_ref' | 'reverses_id' | 'reason' | 'details'>
  >;

export async function record(tx: Tx, actor: Actor, op: NewOperation): Promise<Operation> {
  return one<Operation>(
    tx,
    `insert into cards.operations (receipt, card_id, kind, unit, delta, balance_after, booking_ref, sale_id, order_id,
       external_ref, reverses_id, actor_kind, actor_id, reason, details)
     values ('R-' || lpad(nextval('cards.receipt_number_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     returning *`,
    [
      op.card_id,
      op.kind,
      op.unit,
      op.delta,
      op.balance_after,
      op.booking_ref ?? null,
      op.sale_id ?? null,
      op.order_id ?? null,
      op.external_ref ?? null,
      op.reverses_id ?? null,
      actor.kind,
      actor.id,
      op.reason ?? null,
      JSON.stringify(op.details ?? {}),
    ],
  );
}

/** The database refuses a balance below zero or above the original value, whatever the caller believes. */
export async function moveGiftBalance(tx: Tx, cardId: string, delta: number): Promise<number> {
  const r = await one<{ balance_cents: number }>(
    tx,
    'update cards.gift_accounts set balance_cents = balance_cents + $2 where card_id = $1 returning balance_cents',
    [cardId, delta],
  );
  return r.balance_cents;
}

export async function audit(tx: Tx, actor: Actor, action: string, cardId: string | null, details: object = {}) {
  await tx.query(
    'insert into cards.audit_log (actor_kind, actor_id, action, card_id, details) values ($1,$2,$3,$4,$5)',
    [actor.kind, actor.id, action, cardId, JSON.stringify(details)],
  );
}

/**
 * Runs `work` once per key. A concurrent duplicate waits on the unique index: if the first commits it
 * gets the stored result, if the first rolls back it runs itself.
 */
export async function once<T>(
  tx: Tx,
  scope: string,
  key: string,
  request: unknown,
  work: () => Promise<T>,
): Promise<{ replayed: boolean; result: T }> {
  const print = fingerprint(request);
  const mine = await tx.query(
    'insert into cards.idempotency (scope, key, fingerprint) values ($1,$2,$3) on conflict do nothing',
    [scope, key, print],
  );
  if (!mine.rowCount) {
    const prior = await one<{ fingerprint: Buffer; result: T }>(
      tx,
      'select fingerprint, result from cards.idempotency where scope = $1 and key = $2',
      [scope, key],
    );
    if (!prior.fingerprint.equals(print)) fail('IDEMPOTENCY_MISMATCH');
    return { replayed: true, result: prior.result };
  }
  const result = await work();
  await tx.query('update cards.idempotency set result = $3 where scope = $1 and key = $2', [
    scope,
    key,
    JSON.stringify(result),
  ]);
  return { replayed: false, result: JSON.parse(JSON.stringify(result)) as T };
}

export async function enqueue(tx: Tx, kind: string, payload: object, opts: { key?: string; runAt?: Date } = {}) {
  await tx.query(
    `insert into cards.outbox (kind, dedupe_key, payload, run_at) values ($1,$2,$3, coalesce($4, now()))
     on conflict (dedupe_key) do nothing`,
    [kind, opts.key ?? null, JSON.stringify(payload), opts.runAt ?? null],
  );
}

/**
 * Marks a card as changed and queues its wallet updates. Call last in the transaction: the counter lock
 * is held until commit, which is what keeps update tags in commit order.
 */
export async function changed(tx: Tx, cardId: string, alsoRetired: string[] = []): Promise<void> {
  await one<CardRow>(tx, 'update cards.cards set version = version + 1, updated_at = now() where id = $1 returning *', [
    cardId,
  ]);
  const any = await maybe(
    tx,
    'select 1 from cards.wallet_passes where card_id = $1 and (retired_at is null or id = any($2::uuid[]))',
    [cardId, alsoRetired],
  );
  if (!any) return;
  const { value: tag } = await one<{ value: number }>(
    tx,
    'update cards.update_counter set value = value + 1 returning value',
  );
  const passes = await tx.query<{ id: string }>(
    `update cards.wallet_passes set update_tag = $3, changed_at = greatest(date_trunc('second', now()), changed_at + interval '1 second'), sync_state = 'pending'
     where card_id = $1 and (retired_at is null or id = any($2::uuid[])) returning id`,
    [cardId, alsoRetired, tag],
  );
  for (const p of passes.rows) await enqueue(tx, 'wallet_sync', { passId: p.id }, { key: `wallet:${p.id}:${tag}` });
}
