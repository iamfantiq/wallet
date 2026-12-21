import { one, maybe, type Tx } from '../db';
import type { Lang } from '../ports/reservations';
import { enqueue } from './ledger';

export type DeliveryKind = 'membership_ready' | 'buyer_receipt' | 'gift' | 'replacement' | 'add_link';

/** One row per logical message. Retries reuse the row, so a message can be repeated but a card cannot. */
export async function scheduleDelivery(
  tx: Tx,
  d: { kind: DeliveryKind; key: string; to: string; locale: Lang; cardId?: string; orderId?: string; at?: Date },
): Promise<string> {
  const row = await maybe<{ id: string; scheduled_at: Date }>(
    tx,
    `insert into cards.deliveries (kind, card_id, order_id, dedupe_key, to_email, locale, scheduled_at)
     values ($1,$2,$3,$4,$5,$6, coalesce($7, now())) on conflict (dedupe_key) do nothing returning id, scheduled_at`,
    [d.kind, d.cardId ?? null, d.orderId ?? null, d.key, d.to, d.locale, d.at ?? null],
  );
  if (!row) return (await one<{ id: string }>(tx, 'select id from cards.deliveries where dedupe_key = $1', [d.key])).id;
  await enqueue(tx, 'delivery', { deliveryId: row.id }, { key: `delivery:${row.id}`, runAt: row.scheduled_at });
  return row.id;
}
export async function cancelDeliveries(tx: Tx, cardId: string) {
  await tx.query(
    `update cards.deliveries set state = 'cancelled' where card_id = $1 and state in ('scheduled','failed')`,
    [cardId],
  );
}
/** Messages held back while a card was frozen are queued again once nothing blocks them. */
export async function releaseDeliveries(tx: Tx, cardId: string) {
  const waiting = await tx.query<{ id: string; scheduled_at: Date }>(
    `select id, scheduled_at from cards.deliveries where card_id = $1 and state = 'scheduled'`,
    [cardId],
  );
  for (const d of waiting.rows)
    await enqueue(
      tx,
      'delivery',
      { deliveryId: d.id },
      { runAt: d.scheduled_at > new Date() ? d.scheduled_at : undefined },
    );
}
