import { AppError, fail } from '@/lib/errors';
import { digest, keyedDigest, randomCode, randomToken } from '@/lib/crypto';
import { env } from '@/config/env';
import { maybe, one, pool, transaction } from '../db';
import { limit } from '../rate-limit';
import { mailer } from '../providers/mail';
import { loginCodeMail } from '../mail/templates';
import { reservations } from '../reservations';
import { permissionsOf, type Permission } from './permissions';
import type { Lang } from '../ports/reservations';

/**
 * Passwordless sign-in by emailed code. If the host project already has accounts, replace this file:
 * the rest of the module only needs CustomerSession and StaffSession.
 */
export interface CustomerSession {
  kind: 'customer';
  id: string;
  customerRef: string;
  email: string;
}
export interface StaffSession {
  kind: 'staff';
  id: string;
  staffId: string;
  email: string;
  name: string;
  role: 'reception' | 'manager';
  permissions: Set<Permission>;
  venueIds: string[];
}
const LIFETIME = { customer: '30 days', staff: '12 hours' } as const;
const IDLE = { customer: '30 days', staff: '2 hours' } as const;
const CODE_ATTEMPTS = 5;

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

export async function requestCode(kind: 'customer' | 'staff', rawEmail: string, locale: Lang, ip: string) {
  const email = normalizeEmail(rawEmail);
  await limit(`login-ip:${ip}`, 30, 900);
  await limit(`login:${kind}:${email}`, 5, 900);
  if (kind === 'staff') {
    const known = await maybe(pool(), 'select 1 from cards.staff where email = $1 and disabled_at is null', [email]);
    if (!known) return; // Same response either way, so the form does not reveal who works here.
  }
  const code = randomCode();
  await pool().query(
    `insert into cards.login_codes (kind, email, code_digest, expires_at) values ($1,$2,$3, now() + interval '10 minutes')`,
    [kind, email, keyedDigest('login', `${kind}:${email}:${code}`)],
  );
  await mailer().send({ to: email, ...loginCodeMail(locale, code) });
}

export async function signIn(kind: 'customer' | 'staff', rawEmail: string, code: string, ip: string): Promise<string> {
  const email = normalizeEmail(rawEmail);
  await limit(`login-try:${ip}`, 40, 900);
  // The attempt is counted in its own transaction, so a wrong guess is not rolled back.
  const ok = await transaction(async (tx) => {
    const row = await maybe<{ id: string; attempts: number; match: boolean }>(
      tx,
      `select id, attempts, code_digest = $3 as match from cards.login_codes
       where kind = $1 and email = $2 and used_at is null and expires_at > now()
       order by created_at desc limit 1 for update`,
      [kind, email, keyedDigest('login', `${kind}:${email}:${code}`)],
    );
    if (!row || row.attempts >= CODE_ATTEMPTS) return false;
    await tx.query(
      'update cards.login_codes set attempts = attempts + 1, used_at = case when $2 then now() end where id = $1',
      [row.id, row.match],
    );
    return row.match;
  });
  if (!ok) throw new AppError('NOT_SIGNED_IN', { reason: 'code' });

  const token = randomToken();
  await transaction(async (tx) => {
    let customerRef: string | null = null;
    let staffId: string | null = null;
    if (kind === 'staff')
      staffId = (
        await one<{ id: string }>(tx, 'select id from cards.staff where email = $1 and disabled_at is null', [email])
      ).id;
    else {
      // A first sign-in often comes from a gift, which already says who it is for.
      const gift = await maybe<{ recipient_name: string }>(
        tx,
        'select recipient_name from cards.gift_claims where recipient_email = $1 and claimed_at is null order by card_id limit 1',
        [email],
      );
      const name = gift?.recipient_name ?? email.split('@')[0]!;
      customerRef = (await reservations().ensureCustomer(tx, { email, name })).ref;
    }
    await tx.query(
      `insert into cards.sessions (token_digest, kind, customer_ref, staff_id, email, expires_at)
       values ($1,$2,$3,$4,$5, now() + $6::interval)`,
      [digest(token), kind, customerRef, staffId, email, LIFETIME[kind]],
    );
  });
  return token;
}

async function session(kind: 'customer' | 'staff', token: string | undefined) {
  if (!token) return undefined;
  return maybe<{ id: string; customer_ref: string; staff_id: string; email: string }>(
    pool(),
    `update cards.sessions set last_seen_at = now()
     where token_digest = $1 and kind = $2 and revoked_at is null and expires_at > now()
       and last_seen_at > now() - $3::interval
     returning id, customer_ref, staff_id, email`,
    [digest(token), kind, IDLE[kind]],
  );
}
export async function customerSession(token: string | undefined): Promise<CustomerSession | null> {
  const s = await session('customer', token);
  return s ? { kind: 'customer', id: s.id, customerRef: s.customer_ref, email: s.email } : null;
}
export async function staffSession(token: string | undefined): Promise<StaffSession | null> {
  const s = await session('staff', token);
  if (!s) return null;
  // Read on every request, so removing a role or disabling an account takes effect at once.
  const u = await maybe<{
    name: string;
    role: 'reception' | 'manager';
    extra_permissions: string[];
    venue_ids: string[];
  }>(pool(), 'select name, role, extra_permissions, venue_ids from cards.staff where id = $1 and disabled_at is null', [
    s.staff_id,
  ]);
  if (!u) return null;
  return {
    kind: 'staff',
    id: s.id,
    staffId: s.staff_id,
    email: s.email,
    name: u.name,
    role: u.role,
    permissions: permissionsOf(u.role, u.extra_permissions),
    venueIds: u.venue_ids,
  };
}
export async function signOut(token: string | undefined) {
  if (token)
    await pool().query('update cards.sessions set revoked_at = now() where token_digest = $1', [digest(token)]);
}
export function requirePermission(s: StaffSession, p: Permission) {
  if (!s.permissions.has(p)) fail('FORBIDDEN');
  if (!s.venueIds.includes(env().ARENA_VENUE_ID)) fail('FORBIDDEN');
}
