import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import pg from 'pg';
import { expect } from 'vitest';
import { AppError, type ErrorCode } from '@/lib/errors';
import { digest, randomToken } from '@/lib/crypto';
import { env } from '@/config/env';
import { localDate } from '@/lib/time';
import { customerSession, staffSession, type CustomerSession, type StaffSession } from '@/server/auth/sessions';
import { qrPayload } from '@/server/cards/credentials';
import { ensureMembershipCard, issueCard, periodFor } from '@/server/cards/issue';
import { loadCard } from '@/server/cards/model';
import { prepare, redeem } from '@/server/cards/redeem';
import { many, one, pool, transaction } from '@/server/db';
import { fixtureReservations } from '@/server/fixture/reservations';
import { addBooking, addCustomer, seedCatalogue } from '@/server/fixture/seed';
import { runJobs } from '@/server/jobs';
import { migrate } from '../../scripts/migrate';

export const VENUE = () => env().ARENA_VENUE_ID;
export const key = () => randomUUID();
export const today = () => localDate(new Date());

/** Creates this worker's database next to the base one. The test role needs CREATEDB. */
async function ensureDatabase() {
  const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_BASE });
  await c.connect();
  const name = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  if (!/^\w+$/.test(name)) throw new Error('Unexpected test database name');
  if (!(await c.query('select 1 from pg_database where datname = $1', [name])).rowCount)
    await c.query(`create database ${name}`);
  await c.end();
}
let ready = false;
export async function reset() {
  if (!ready) {
    await ensureDatabase();
    const quiet = console.log;
    console.log = () => {};
    await pool().query(
      'drop schema if exists cards cascade; drop schema if exists fixture cascade; drop table if exists public.cards_schema_migrations',
    );
    await migrate('up');
    console.log = quiet;
    ready = true;
  } else {
    const tables = await many<{ t: string }>(
      pool(),
      `select schemaname || '.' || tablename as t from pg_tables where schemaname in ('cards','fixture') and tablename <> 'update_counter'`,
    );
    await pool().query(`truncate ${tables.map((x) => x.t).join(',')} restart identity cascade`);
  }
  await transaction(seedCatalogue);
}

export async function staff(
  role: 'reception' | 'manager' = 'reception',
  extra: string[] = [],
  venues = [VENUE()],
): Promise<StaffSession> {
  const email = `${randomUUID()}@staff.test`;
  const u = await one<{ id: string }>(
    pool(),
    'insert into cards.staff (email,name,role,extra_permissions,venue_ids) values ($1,$2,$3,$4,$5) returning id',
    [email, 'Tests Darbinieks', role, extra, venues],
  );
  const token = randomToken();
  await pool().query(
    `insert into cards.sessions (token_digest,kind,staff_id,email,expires_at) values ($1,'staff',$2,$3, now() + interval '1 hour')`,
    [digest(token), u.id, email],
  );
  return (await staffSession(token))!;
}
export async function customer(name = 'Līga Šķēle', email = `${randomUUID()}@customer.test`): Promise<CustomerSession> {
  const ref = await transaction((tx) => addCustomer(tx, name, email));
  const token = randomToken();
  await pool().query(
    `insert into cards.sessions (token_digest,kind,customer_ref,email,expires_at) values ($1,'customer',$2,$3, now() + interval '1 hour')`,
    [digest(token), ref, email],
  );
  return (await customerSession(token))!;
}
export async function member(product = 'base-m', who?: CustomerSession) {
  const c = who ?? (await customer());
  const { cardId, membershipRef } = await transaction(async (tx) => {
    const days = product === 'pro' ? 90 : 60;
    const m = await fixtureReservations.createMembership(tx, {
      customerRef: c.customerRef,
      productCode: product,
      ...periodFor(today(), days),
      purchaseRef: key(),
    });
    return { cardId: (await ensureMembershipCard(tx, m.ref, 'lv')).cardId, membershipRef: m.ref };
  });
  return { session: c, cardId, membershipRef, qr: await qrOf(cardId) };
}
export async function qrOf(cardId: string) {
  return transaction(async (tx) => qrPayload((await loadCard(tx, cardId)).credential!));
}
export const card = (id: string) => transaction((tx) => loadCard(tx, id));
export const left = async (id: string) => (await card(id)).left;

let n = 0;
export async function booking(c: CustomerSession, o: Partial<Parameters<typeof addBooking>[2]> = {}) {
  const ref = o.ref ?? `T-${++n}-${randomUUID().slice(0, 6)}`;
  await transaction((tx) => addBooking(tx, VENUE(), { customerRef: c.customerRef, ...o, ref }));
  return ref;
}
export const bookingRow = (ref: string) => transaction((tx) => fixtureReservations.booking(tx, ref));

/** Issues a gift at the desk and claims it for `who`. */
export async function gift(cents = 5000, who?: CustomerSession) {
  const c = who ?? (await customer());
  const mgr = await staff('manager');
  const r = await issueCard(
    mgr,
    {
      kind: 'gift',
      amountCents: cents,
      design: 'orange',
      recipientName: 'Līga',
      recipientEmail: c.email,
      basis: { type: 'sale', reference: `T-${randomUUID()}` },
      locale: 'lv',
    },
    key(),
  );
  await runJobs();
  const { claimGift } = await import('@/server/cards/gifts');
  await claimGift(c, await claimTokenFor(c.email));
  return { session: c, cardId: r.result.cardId, qr: await qrOf(r.result.cardId) };
}
export const mailsTo = (email: string) =>
  many<{ subject: string; body: string; html: string }>(
    pool(),
    'select subject, body, html from fixture.mail_sink where to_email = $1 order by id',
    [email],
  );
export async function claimTokenFor(email: string) {
  const all = (await mailsTo(email)).map((m) => /claim#([\w-]+)/.exec(m.body)?.[1]).filter(Boolean);
  return all.at(-1)!;
}

export async function visit(s: StaffSession, qr: string, bookingRef: string) {
  const c = await prepare(s, { source: { qr }, target: { bookingRef }, owner: { personMatches: true } });
  return redeem(s, c.confirmationId, key());
}
export async function pay(s: StaffSession, qr: string, bookingRef: string, amountCents: number) {
  const c = await prepare(s, { source: { qr }, target: { bookingRef }, amountCents, owner: { personMatches: true } });
  return redeem(s, c.confirmationId, key());
}
export async function code(p: Promise<unknown>): Promise<ErrorCode | 'OK'> {
  try {
    await p;
    return 'OK';
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
}
export const ops = (cardId: string) =>
  many<{ id: string; kind: string; delta: number; balance_after: number }>(
    pool(),
    'select id, kind, delta, balance_after from cards.operations where card_id = $1 order by seq',
    [cardId],
  );

/** Minimal reader for the archives the pass library writes. */
export function unzip(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const end = buf.lastIndexOf(Buffer.from('504b0506', 'hex'));
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const [method, size, nameLen, extra, comment, local] = [
      buf.readUInt16LE(at + 10),
      buf.readUInt32LE(at + 20),
      buf.readUInt16LE(at + 28),
      buf.readUInt16LE(at + 30),
      buf.readUInt16LE(at + 32),
      buf.readUInt32LE(at + 42),
    ];
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    at += 46 + nameLen + extra + comment;
  }
  return out;
}
export const passJson = (buf: Buffer) => JSON.parse(unzip(buf)['pass.json']!.toString('utf8'));
export { expect };
