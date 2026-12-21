import { X509Certificate } from 'node:crypto';
import { env } from '@/config/env';
import { many, one, pool } from '../db';
import { reservations } from '../reservations';
import { transaction } from '../db';
import { appleCertificates, applePassType } from '../providers/apple/pass';

/** Counts only: safe to send to any monitoring system. */
export async function health() {
  const q = await one<
    Record<
      | 'due'
      | 'oldest_due_seconds'
      | 'gave_up'
      | 'rejected_payment_events'
      | 'payments_to_review'
      | 'failed_wallet_updates',
      number
    >
  >(
    pool(),
    `select
       (select count(*) from cards.outbox where done_at is null and failed_at is null and run_at <= now())::int as due,
       (select coalesce(extract(epoch from now() - min(run_at)),0)::int from cards.outbox where done_at is null and failed_at is null and run_at <= now()) as oldest_due_seconds,
       (select count(*) from cards.outbox where failed_at is not null)::int as gave_up,
       (select count(*) from cards.event_inbox where state = 'failed')::int as rejected_payment_events,
       (select count(*) from cards.payments where needs_review)::int as payments_to_review,
       (select count(*) from cards.wallet_passes where sync_state = 'failed')::int as failed_wallet_updates`,
  );
  let certificateDaysLeft: number | null = null;
  let signing: 'off' | 'test' | 'live' | 'broken' = 'off';
  if (env().FEATURE_APPLE_WALLET) {
    try {
      const days = (['membership', 'gift'] as const).map((k) => {
        const c = appleCertificates(applePassType(k));
        return Math.min(
          ...[c.signerCert, c.wwdr].map((x) => (Date.parse(new X509Certificate(x).validTo) - Date.now()) / 86_400_000),
        );
      });
      certificateDaysLeft = Math.floor(Math.min(...days));
      signing = certificateDaysLeft < 0 ? 'broken' : env().APPLE_SIGNING_MODE;
    } catch {
      signing = 'broken';
    }
  }
  const ok =
    signing !== 'broken' &&
    !q.gave_up &&
    !q.rejected_payment_events &&
    q.oldest_due_seconds < 900 &&
    (certificateDaysLeft ?? 99) > 30;
  return { ok, ...q, signing, certificateDaysLeft };
}

export interface Finding {
  check: string;
  subject: string;
  detail: string;
}
/** Read-only comparison of everything that should agree. Reports, never repairs. */
export async function reconcile(): Promise<Finding[]> {
  const out: Finding[] = [];
  const sql = async (check: string, query: string) => {
    for (const r of await many<{ subject: string; detail: string }>(pool(), query)) out.push({ check, ...r });
  };
  await sql(
    'gift ledger does not match balance',
    `select c.public_number as subject, 'ledger ' || coalesce(sum(o.delta),0) || ', balance ' || g.balance_cents as detail
     from cards.gift_accounts g join cards.cards c on c.id = g.card_id left join cards.operations o on o.card_id = g.card_id
     group by c.public_number, g.balance_cents having coalesce(sum(o.delta),0) <> g.balance_cents`,
  );
  await sql(
    'paid order without a gift',
    `select id::text as subject, 'state ' || payment_state as detail from cards.orders where payment_state = 'paid' and card_id is null`,
  );
  await sql(
    'payment needs review',
    `select coalesce(order_id::text, 'unknown order') as subject, coalesce(note, role) as detail from cards.payments where needs_review`,
  );
  await sql(
    'gift not delivered',
    `select c.public_number as subject, d.state || coalesce(': ' || d.last_error, '') as detail from cards.deliveries d join cards.cards c on c.id = d.card_id
     where d.kind = 'gift' and c.state = 'unclaimed' and (d.state = 'failed' or (d.state = 'scheduled' and d.scheduled_at < now() - interval '15 minutes'))`,
  );
  await sql(
    'wallet update failed or late',
    `select c.public_number as subject, p.provider || ' ' || p.sync_state as detail from cards.wallet_passes p join cards.cards c on c.id = p.card_id
     where p.sync_state = 'failed' or (p.sync_state = 'pending' and p.changed_at < now() - interval '15 minutes')`,
  );
  await sql(
    'job stuck',
    `select kind || ' #' || id as subject, coalesce(last_error, 'waiting') as detail from cards.outbox
     where done_at is null and (failed_at is not null or run_at < now() - interval '15 minutes')`,
  );
  // Memberships are checked against their owner system, one by one.
  await transaction(async (tx) => {
    const cards = await many<{ public_number: string; entitlement_ref: string; customer_ref: string }>(
      tx,
      `select public_number, entitlement_ref, customer_ref from cards.cards where type = 'membership'`,
    );
    for (const c of cards) {
      const m = await reservations().membership(tx, c.entitlement_ref);
      if (!m)
        out.push({
          check: 'membership is missing in the booking system',
          subject: c.public_number,
          detail: 'orphaned card',
        });
      else if (m.customerRef !== c.customer_ref)
        out.push({ check: 'membership has another owner', subject: c.public_number, detail: 'owner differs' });
    }
  });
  return out;
}
