import { digest, randomToken, seal, unseal } from '@/lib/crypto';
import { fail } from '@/lib/errors';
import { maybe, one, type Tx } from '../db';
import type { Credential } from './model';

/**
 * QR format, version 1: "PBCARD1:" followed by 256 random bits. It carries no number, name, balance or
 * link, and it identifies a card without authorising anything on its own.
 */
const FORMAT = /^PBCARD1:([A-Za-z0-9_-]{43})$/;
const sealContext = (cardId: string) => `qr:${cardId}`;

export function parseQr(text: string): string | null {
  return FORMAT.exec(text)?.[1] ?? null;
}
export const qrPayload = (c: Credential): string => `PBCARD1:${unseal(c.token_sealed, sealContext(c.card_id))}`;

export async function issueCredential(tx: Tx, cardId: string): Promise<Credential> {
  const token = randomToken();
  return one<Credential>(
    tx,
    `insert into cards.credentials (card_id, generation, token_digest, token_sealed)
     values ($1, (select coalesce(max(generation), 0) + 1 from cards.credentials where card_id = $1), $2, $3) returning *`,
    [cardId, digest(token), seal(token, sealContext(cardId))],
  );
}
/** Finds the card for a scanned code. A replaced code is reported as revoked, never as the card it belonged to. */
export async function cardIdForQr(tx: Tx, qr: string): Promise<string> {
  const token = parseQr(qr) ?? fail('UNKNOWN_CODE');
  const c = await maybe<Credential>(tx, 'select * from cards.credentials where token_digest = $1', [digest(token)]);
  if (!c) return fail('UNKNOWN_CODE');
  if (c.revoked_at) return fail('REVOKED');
  return c.card_id;
}
