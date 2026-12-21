import { z } from 'zod';
import { env } from '@/config/env';
import { AppError, fail } from '@/lib/errors';
import { fingerprint } from '@/lib/crypto';
import { log, safeError } from '@/lib/log';
import { many, one, pool, transaction } from '../db';
import { requirePermission, type StaffSession } from '../auth/sessions';
import { assertGiftAmount, createGift, emailText, GIFT_DESIGNS, lineText, localeText, staffActor } from './issue';
import { audit } from './ledger';

export const batchInput = z.object({
  reason: lineText(200),
  senderName: lineText(60),
  message: z.string().trim().max(300).optional(),
  design: z.enum(GIFT_DESIGNS),
  locale: localeText,
  /** The total the manager saw and approved. A mismatch stops the batch. */
  confirmedTotalCents: z.number().int().positive(),
  rows: z.array(z.object({ name: lineText(60), email: emailText, amountCents: z.number().int() })).min(1),
});

/** Complimentary partner gifts. The list is fixed once; each row is then issued in its own transaction. */
export async function issueBatch(staff: StaffSession, input: z.infer<typeof batchInput>, key: string) {
  if (!env().FEATURE_BATCH_ISSUE) fail('FEATURE_DISABLED');
  requirePermission(staff, 'cards.batch');
  if (input.rows.length > env().BATCH_MAX_ROWS) fail('BAD_REQUEST', { field: 'rows', max: env().BATCH_MAX_ROWS });
  input.rows.forEach((r) => assertGiftAmount(r.amountCents));
  if (new Set(input.rows.map((r) => r.email)).size !== input.rows.length)
    fail('BAD_REQUEST', { field: 'rows', reason: 'duplicate_email' });
  const total = input.rows.reduce((n, r) => n + r.amountCents, 0);
  if (total !== input.confirmedTotalCents) fail('BAD_REQUEST', { field: 'confirmedTotalCents', totalCents: total });

  const print = fingerprint(input);
  const batchId = await transaction(async (tx) => {
    const made = await tx.query<{ id: string }>(
      `insert into cards.batches (request_key, fingerprint, staff_id, reason, total_cents) values ($1,$2,$3,$4,$5)
       on conflict (request_key) do nothing returning id`,
      [key, print, staff.staffId, input.reason, total],
    );
    if (!made.rows[0]) {
      const prior = await one<{ id: string; fingerprint: Buffer; staff_id: string }>(
        tx,
        'select * from cards.batches where request_key = $1',
        [key],
      );
      if (prior.staff_id !== staff.staffId || !prior.fingerprint.equals(print)) fail('IDEMPOTENCY_MISMATCH');
      return prior.id;
    }
    const id = made.rows[0].id;
    for (const [i, r] of input.rows.entries())
      await tx.query(
        'insert into cards.batch_rows (batch_id, row_number, recipient_name, recipient_email, amount_cents) values ($1,$2,$3,$4,$5)',
        [id, i + 1, r.name, r.email, r.amountCents],
      );
    await audit(tx, staffActor(staff), 'batch.create', null, {
      batchId: id,
      rows: input.rows.length,
      totalCents: total,
    });
    return id;
  });
  await runRows(staff, batchId, input);
  return batchResult(batchId);
}

async function runRows(staff: StaffSession, batchId: string, input: z.infer<typeof batchInput>) {
  const todo = await many<{ row_number: number }>(
    pool(),
    `select row_number from cards.batch_rows where batch_id = $1 and state <> 'issued' order by row_number`,
    [batchId],
  );
  for (const { row_number } of todo) {
    try {
      await transaction(async (tx) => {
        const row = await one<{ state: string; recipient_name: string; recipient_email: string; amount_cents: number }>(
          tx,
          'select * from cards.batch_rows where batch_id = $1 and row_number = $2 for update',
          [batchId, row_number],
        );
        if (row.state === 'issued') return;
        const cardId = await createGift(tx, staffActor(staff), {
          amountCents: row.amount_cents,
          design: input.design,
          recipientName: row.recipient_name,
          recipientEmail: row.recipient_email,
          senderName: input.senderName,
          message: input.message,
          locale: input.locale,
          origin: 'complimentary',
          promotional: true,
          sourceRef: `batch:${batchId}:${row_number}`,
          reason: input.reason,
        });
        await tx.query(
          `update cards.batch_rows set state = 'issued', card_id = $3, error = null where batch_id = $1 and row_number = $2`,
          [batchId, row_number, cardId],
        );
      });
    } catch (e) {
      log.warn('batch row failed', { code: e instanceof AppError ? e.code : 'INTERNAL' });
      await pool().query(
        `update cards.batch_rows set state = 'failed', error = $3 where batch_id = $1 and row_number = $2 and state <> 'issued'`,
        [batchId, row_number, e instanceof AppError ? e.code : safeError(e)],
      );
    }
  }
}
export async function batchResult(batchId: string) {
  const rows = await many<{
    row_number: number;
    recipient_name: string;
    amount_cents: number;
    state: string;
    error: string | null;
    number: string | null;
  }>(
    pool(),
    `select r.row_number, r.recipient_name, r.amount_cents, r.state, r.error, c.public_number as number
     from cards.batch_rows r left join cards.cards c on c.id = r.card_id where r.batch_id = $1 order by r.row_number`,
    [batchId],
  );
  return {
    batchId,
    issued: rows.filter((r) => r.state === 'issued').length,
    failed: rows.filter((r) => r.state === 'failed').length,
    issuedCents: rows.filter((r) => r.state === 'issued').reduce((n, r) => n + r.amount_cents, 0),
    rows: rows.map((r) => ({
      row: r.row_number,
      name: r.recipient_name,
      amountCents: r.amount_cents,
      state: r.state,
      number: r.number,
      error: r.error ? 'failed' : null,
    })),
  };
}
