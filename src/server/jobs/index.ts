import { env } from '@/config/env';
import { digest, keyedDigest } from '@/lib/crypto';
import { log, safeError } from '@/lib/log';
import { many, maybe, one, pool, transaction } from '../db';
import { processPaymentEvent } from '../cards/gifts';
import { changed } from '../cards/ledger';
import { loadCard } from '../cards/model';
import { mailer, type Mail } from '../providers/mail';
import { giftMail, membershipMail, receiptMail } from '../mail/templates';
import { syncGoogle, syncPassExclusive } from '../providers/google';
import { notifyDevices } from '../providers/apple/service';
import type { Lang } from '../ports/reservations';

const LEASE_SECONDS = 120;
export const MAX_ATTEMPTS = 10;
interface Job {
  id: number;
  kind: string;
  payload: Record<string, string>;
  attempts: number;
}

/** Runs due jobs until none are left. Safe to run from several processes at once. */
export async function runJobs(maxJobs = 200): Promise<{ done: number; failed: number }> {
  let done = 0;
  let failed = 0;
  while (done + failed < maxJobs) {
    const [job] = await many<Job>(
      pool(),
      `update cards.outbox set attempts = attempts + 1, locked_until = now() + make_interval(secs => $1)
       where id = (select id from cards.outbox where done_at is null and failed_at is null and run_at <= now()
         and (locked_until is null or locked_until < now()) order by run_at, id for update skip locked limit 1)
       returning id, kind, payload, attempts`,
      [LEASE_SECONDS],
    );
    if (!job) break;
    try {
      await handle(job);
      await pool().query(
        'update cards.outbox set done_at = now(), locked_until = null, last_error = null where id = $1',
        [job.id],
      );
      done++;
    } catch (e) {
      failed++;
      const final = job.attempts >= MAX_ATTEMPTS;
      log[final ? 'error' : 'warn'](final ? 'job gave up' : 'job will retry', {
        job: job.id,
        kind: job.kind,
        attempt: job.attempts,
      });
      // 15 s, 30 s, 1 min and so on up to an hour.
      await pool().query(
        `update cards.outbox set locked_until = null, last_error = $2, failed_at = case when $3 then now() end,
           run_at = now() + make_interval(secs => least(3600, 15 * 2 ^ ($4 - 1))) where id = $1`,
        [job.id, safeError(e), final, job.attempts],
      );
      await onFailure(job, safeError(e), final);
    }
  }
  return { done, failed };
}

async function handle(job: Job): Promise<void> {
  switch (job.kind) {
    case 'wallet_sync':
      return syncWallet(job.payload.passId!);
    case 'card_refresh':
      return transaction(async (tx) => {
        await tx.query('select 1 from cards.cards where id = $1 for update', [job.payload.cardId]);
        await changed(tx, job.payload.cardId!);
      });
    case 'delivery':
      return deliver(job.payload.deliveryId!);
    case 'payment_event':
      return processPaymentEvent(job.payload.eventId!);
    default:
      throw new Error('Unknown job');
  }
}
async function onFailure(job: Job, error: string, final: boolean) {
  if (job.kind === 'wallet_sync')
    await pool().query(
      `update cards.wallet_passes set last_error = $2, sync_state = case when $3 then 'failed' else sync_state end where id = $1`,
      [job.payload.passId, error, final],
    );
  if (job.kind === 'delivery')
    await pool().query(
      `update cards.deliveries set attempts = attempts + 1, last_error = $2, state = case when $3 and state = 'scheduled' then 'failed' else state end where id = $1`,
      [job.payload.deliveryId, error, final],
    );
  if (job.kind === 'payment_event' && final)
    await pool().query(
      `update cards.event_inbox set state = 'failed', note = $2 where provider = 'payments' and event_id = $1`,
      [job.payload.eventId, error],
    );
}

export async function syncWallet(passId: string) {
  const p = await maybe<{ provider: string }>(pool(), 'select provider from cards.wallet_passes where id = $1', [
    passId,
  ]);
  if (!p) return;
  if (p.provider === 'google') return env().FEATURE_GOOGLE_WALLET ? syncPassExclusive(passId, syncGoogle) : undefined;
  if (!env().FEATURE_APPLE_WALLET) return;
  // Wallet fetches the pass itself and always gets the latest version, so the push carries no state.
  await notifyDevices(passId);
  await pool().query(
    `update cards.wallet_passes set synced_tag = update_tag, sync_state = 'synced', last_error = null where id = $1`,
    [passId],
  );
}

interface Delivery {
  id: string;
  kind: 'membership_ready' | 'buyer_receipt' | 'gift' | 'replacement' | 'add_link';
  card_id: string | null;
  order_id: string | null;
  to_email: string;
  locale: Lang;
  scheduled_at: Date;
  state: string;
}
/** The same delivery always yields the same link, so a repeated message is never one with a dead link. */
const claimToken = (deliveryId: string) => keyedDigest('claim-link', deliveryId).toString('base64url');

export async function deliver(deliveryId: string) {
  const mail = await transaction(async (tx): Promise<Mail | null> => {
    const ref = await maybe<Delivery>(tx, 'select * from cards.deliveries where id = $1', [deliveryId]);
    if (!ref) return null;
    // Card first, then delivery: the same order as every path that cancels a delivery.
    const card = ref.card_id ? await loadCard(tx, ref.card_id, { lock: true }) : null;
    const d = await one<Delivery>(tx, 'select * from cards.deliveries where id = $1 for update', [deliveryId]);
    if (d.state !== 'scheduled') return null;
    if (d.scheduled_at > new Date()) throw new Error('Too early');
    const l = d.locale;
    const head = { to: d.to_email, key: `delivery-${d.id}` };

    if (d.kind === 'buyer_receipt') {
      const o = await one<{
        id: string;
        amount_cents: number;
        recipient_name: string;
        deliver_at: Date | null;
        number: string;
      }>(
        tx,
        'select o.*, c.public_number as number from cards.orders o join cards.cards c on c.id = o.card_id where o.id = $1',
        [d.order_id],
      );
      return {
        ...head,
        ...receiptMail(l, {
          orderId: o.id,
          number: o.number,
          amountCents: o.amount_cents,
          recipient: o.recipient_name,
          deliverAt: o.deliver_at,
        }),
      };
    }
    if (!card || card.row.state === 'void') {
      await tx.query(`update cards.deliveries set state = 'cancelled' where id = $1`, [d.id]);
      return null;
    }
    if (d.kind !== 'gift')
      return { ...head, ...membershipMail(l, d.kind, { cardId: card.row.id, product: card.row.product.name[l] }) };

    // Frozen gifts wait. Lifting the freeze queues the message again.
    if (card.holds.length) {
      await tx.query(`update cards.deliveries set last_error = 'held while the card is frozen' where id = $1`, [d.id]);
      return null;
    }
    const token = claimToken(d.id);
    const days = env().GIFT_CLAIM_DAYS;
    const g = await maybe<{ recipient_email: string; sender_name: string | null; message: string | null }>(
      tx,
      `update cards.gift_claims set token_digest = $2, token_expires_at = now() + make_interval(days => $3)
       where card_id = $1 and claimed_at is null returning *`,
      [card.row.id, digest(token), days],
    );
    if (!g) {
      await tx.query(`update cards.deliveries set state = 'cancelled' where id = $1`, [d.id]);
      return null;
    }
    return {
      ...head,
      to: g.recipient_email,
      ...giftMail(l, { sender: g.sender_name, message: g.message, amountCents: card.total, token, days }),
    };
  });
  if (!mail) return;
  await mailer().send(mail);
  await pool().query(
    `update cards.deliveries set state = 'sent', sent_at = now(), attempts = attempts + 1, last_error = null where id = $1`,
    [deliveryId],
  );
}

/** Puts given-up jobs back in the queue, for one card or for everything. */
export async function retryFailed(cardId?: string): Promise<number> {
  return transaction(async (tx) => {
    const r = await tx.query(
      `update cards.outbox set failed_at = null, attempts = 0, run_at = now() where failed_at is not null and ($1::uuid is null
         or payload->>'passId' in (select id::text from cards.wallet_passes where card_id = $1)
         or payload->>'deliveryId' in (select id::text from cards.deliveries where card_id = $1))`,
      [cardId ?? null],
    );
    await tx.query(
      `update cards.deliveries set state = 'scheduled' where state = 'failed' and ($1::uuid is null or card_id = $1)`,
      [cardId ?? null],
    );
    return r.rowCount ?? 0;
  });
}
