import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '@/config/env';
import { digest, keyedDigest, randomToken, seal, unseal } from '@/lib/crypto';
import { fail } from '@/lib/errors';
import { log } from '@/lib/log';
import { many, maybe, one, pool, transaction, type Tx } from '../../db';
import type { CustomerSession } from '../../auth/sessions';
import { enqueue } from '../../cards/ledger';
import { ownedCard } from '../../cards/queries';
import { passContent, type WalletPass } from '../content';
import { limit } from '../../rate-limit';
import { applePassType, buildApplePass } from './pass';
import { pusher } from './apns';

const deviceDigest = (id: string) => keyedDigest('apple-device', id);

/** One pass per credential. Downloading again returns the same serial with current data. */
export async function applePassFor(s: CustomerSession, cardId: string): Promise<Buffer> {
  if (!env().FEATURE_APPLE_WALLET) fail('FEATURE_DISABLED');
  await limit(`pass:${s.customerRef}`, 30, 600);
  const passId = await transaction(async (tx) => {
    const c = await ownedCard(tx, s, cardId, { lock: true });
    if (c.row.state !== 'active' || !c.credential) fail('VOID');
    const found = await maybe<WalletPass>(
      tx,
      `select * from cards.wallet_passes where credential_id = $1 and provider = 'apple'`,
      [c.credential!.id],
    );
    if (found) return found.id;
    const serial = randomUUID();
    const auth = randomToken();
    const tag = await one<{ value: number }>(tx, 'update cards.update_counter set value = value + 1 returning value');
    return (
      await one<WalletPass>(
        tx,
        `insert into cards.wallet_passes (card_id, credential_id, provider, pass_type, serial, auth_digest, auth_sealed, update_tag, synced_tag, sync_state)
         values ($1,$2,'apple',$3,$4,$5,$6,$7,$7,'synced') returning *`,
        [
          cardId,
          c.credential!.id,
          applePassType(c.row.type),
          serial,
          digest(auth),
          seal(auth, `apple-auth:${serial}`),
          tag.value,
        ],
      )
    ).id;
  });
  const content = await transaction((tx) => passContent(tx, passId));
  return buildApplePass(content!);
}

// ------------------------------------------------------- the web service Wallet itself calls

async function authorised(tx: Tx, header: string | null, passType: string, serial: string): Promise<WalletPass | null> {
  const token = /^ApplePass ([\w-]{16,200})$/.exec(header ?? '')?.[1];
  if (!token) return null;
  return (
    (await maybe<WalletPass>(
      tx,
      `select * from cards.wallet_passes where provider = 'apple' and pass_type = $1 and serial = $2 and auth_digest = $3`,
      [passType, serial, digest(token)],
    )) ?? null
  );
}

export async function registerDevice(p: {
  device: string;
  passType: string;
  serial: string;
  auth: string | null;
  pushToken: string;
}): Promise<200 | 201 | 401> {
  return transaction(async (tx) => {
    const pass = await authorised(tx, p.auth, p.passType, p.serial);
    if (!pass) return 401;
    const d = deviceDigest(p.device);
    await tx.query(
      `insert into cards.apple_devices (device_digest, push_token_sealed) values ($1,$2)
       on conflict (device_digest) do update set push_token_sealed = $2, updated_at = now()`,
      [d, seal(p.pushToken, 'push-token')],
    );
    const r = await tx.query(
      'insert into cards.apple_registrations (device_digest, pass_id) values ($1,$2) on conflict do nothing',
      [d, pass.id],
    );
    // The pass may have changed between download and registration. The device cannot know, so tell it once.
    if (r.rowCount && pass.changed_at > pass.created_at) await enqueue(tx, 'wallet_sync', { passId: pass.id });
    return r.rowCount ? 201 : 200;
  });
}
export async function unregisterDevice(p: {
  device: string;
  passType: string;
  serial: string;
  auth: string | null;
}): Promise<200 | 401> {
  return transaction(async (tx) => {
    const pass = await authorised(tx, p.auth, p.passType, p.serial);
    if (!pass) return 401;
    const d = deviceDigest(p.device);
    await tx.query('delete from cards.apple_registrations where device_digest = $1 and pass_id = $2', [d, pass.id]);
    await tx.query(
      'delete from cards.apple_devices where device_digest = $1 and not exists (select 1 from cards.apple_registrations where device_digest = $1)',
      [d],
    );
    return 200;
  });
}
/** Apple defines the device identifier as the secret for this call. Only that device's own passes are listed. */
export async function updatedSerials(p: { device: string; passType: string; since: string | null }) {
  const since = /^\d{1,15}$/.test(p.since ?? '') ? Number(p.since) : 0;
  const rows = await many<{ serial: string; update_tag: number }>(
    pool(),
    `select p.serial, p.update_tag from cards.apple_registrations r join cards.wallet_passes p on p.id = r.pass_id
     where r.device_digest = $1 and p.pass_type = $2 and p.update_tag > $3 order by p.update_tag`,
    [deviceDigest(p.device), p.passType, since],
  );
  if (!rows.length) return null;
  return { serialNumbers: rows.map((r) => r.serial), lastUpdated: String(rows.at(-1)!.update_tag) };
}
export async function latestPass(p: {
  passType: string;
  serial: string;
  auth: string | null;
  modifiedSince: string | null;
}) {
  const content = await transaction(async (tx) => {
    const pass = await authorised(tx, p.auth, p.passType, p.serial);
    return pass ? passContent(tx, pass.id) : null;
  });
  if (!content) return { status: 401 as const };
  // changed_at moves by at least one whole second per change, so this date alone tells versions apart.
  const lastModified = content.pass.changed_at.toUTCString();
  const since = Date.parse(p.modifiedSince ?? '');
  if (since >= content.pass.changed_at.getTime()) return { status: 304 as const, lastModified };
  return { status: 200 as const, lastModified, body: buildApplePass(content) };
}
const logBody = z.object({ logs: z.array(z.string()).max(50) });
/** Device logs can hold tokens and identifiers. Only the number of lines is kept. */
export function acceptDeviceLog(body: unknown) {
  const p = logBody.safeParse(body);
  log.warn('apple wallet reported a problem', { count: p.success ? p.data.logs.length : 0 });
}

/** Tells each registered device to fetch the pass. Each device is tracked, so a retry reaches only the missed ones. */
export async function notifyDevices(passId: string): Promise<void> {
  const send = pusher();
  const pass = await one<WalletPass>(pool(), 'select * from cards.wallet_passes where id = $1', [passId]);
  const waiting = await many<{ device_digest: Buffer; push_token_sealed: string }>(
    pool(),
    `select r.device_digest, d.push_token_sealed from cards.apple_registrations r
     join cards.apple_devices d on d.device_digest = r.device_digest where r.pass_id = $1 and r.notified_tag < $2`,
    [passId, pass.update_tag],
  );
  if (!waiting.length) return;
  if (!send) return log.info('apple push is switched off', { count: waiting.length });
  const results = await send.push(
    pass.pass_type,
    waiting.map((w) => unseal(w.push_token_sealed, 'push-token')),
  );
  let retry = 0;
  for (const [i, r] of results.entries()) {
    const d = waiting[i]!;
    if (r === 'sent')
      await pool().query(
        'update cards.apple_registrations set notified_tag = greatest(notified_tag, $3) where device_digest = $1 and pass_id = $2',
        [d.device_digest, passId, pass.update_tag],
      );
    // Only this token is known to be dead. If the device has registered a newer one meanwhile, keep it.
    else if (r === 'gone')
      await pool().query('delete from cards.apple_devices where device_digest = $1 and push_token_sealed = $2', [
        d.device_digest,
        d.push_token_sealed,
      ]);
    else retry++;
  }
  if (retry) throw new Error(`Apple push failed for ${retry} device(s)`);
}
