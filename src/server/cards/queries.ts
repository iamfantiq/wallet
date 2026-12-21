import { z } from 'zod';
import { AppError, fail } from '@/lib/errors';
import { many, maybe, one, pool, transaction, type Tx } from '../db';
import { limit } from '../rate-limit';
import { reservations } from '../reservations';
import { requirePermission, type CustomerSession, type StaffSession } from '../auth/sessions';
import { loadCard } from './model';
import { cardFacts, maskEmail, operationsOf } from './redeem';

// ---------------------------------------------------------------- owner

export async function myCards(s: CustomerSession) {
  return transaction(async (tx) => {
    const ids = await many<{ id: string }>(
      tx,
      'select id from cards.cards where customer_ref = $1 order by created_at desc, id',
      [s.customerRef],
    );
    const out = [];
    for (const { id } of ids) {
      const last = await maybe<{ created_at: Date }>(
        tx,
        'select created_at from cards.operations where card_id = $1 order by seq desc limit 1',
        [id],
      );
      out.push({ ...cardFacts(await loadCard(tx, id)), lastActivity: last?.created_at ?? null });
    }
    return out;
  });
}
/** Someone else's card and a card that does not exist look the same. */
export async function ownedCard(tx: Tx, s: CustomerSession, cardId: string, opts: { lock?: boolean } = {}) {
  const c = await loadCard(tx, cardId, opts);
  if (c.row.customer_ref !== s.customerRef) fail('NOT_FOUND');
  return c;
}
export async function myCard(s: CustomerSession, cardId: string) {
  return transaction(async (tx) => {
    const c = await ownedCard(tx, s, cardId);
    const owner = await reservations().customer(tx, s.customerRef);
    const ops = await operationsOf(tx, cardId);
    return {
      ...cardFacts(c),
      ownerName: owner?.name ?? '',
      reportedLost: c.holds.some((h) => h.kind === 'reported_lost'),
      activity: ops.map((o) => ({
        receipt: o.receipt,
        kind: o.kind,
        unit: o.unit,
        delta: o.delta,
        after: o.balance_after,
        reference: o.booking_ref ?? o.sale_reference,
        at: o.created_at,
      })),
    };
  });
}

// ---------------------------------------------------------------- staff

export const listInput = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(['membership', 'gift']).optional(),
  status: z.enum(['active', 'unclaimed', 'frozen', 'expired', 'exhausted', 'not_started', 'void']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
const PAGE = 25;
/** Memberships take their balance and dates from the booking system, so status is filtered after loading. */
const SCAN = 500;

export async function listCards(staff: StaffSession, f: z.infer<typeof listInput>) {
  requirePermission(staff, 'cards.view');
  await limit(`list:${staff.staffId}`, 120, 60);
  return transaction(async (tx) => {
    let where = 'true';
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where += ` and ${sql.replaceAll('?', `$${params.length}`)}`;
    };
    if (f.type) add('c.type = ?', f.type);
    if (f.q) {
      const people = await reservations().searchCustomers(tx, f.q, 100);
      params.push(
        `%${f.q.replace(/[\\%_]/g, '\\$&')}%`,
        people.map((p) => p.ref),
      );
      const [like, refs] = [`$${params.length - 1}`, `$${params.length}`];
      where += ` and (c.public_number ilike ${like} or c.customer_ref = any(${refs}::text[])
        or exists (select 1 from cards.gift_claims g where g.card_id = c.id and g.claimed_at is null
                   and (g.recipient_email ilike ${like} or g.recipient_name ilike ${like})))`;
    }
    if (f.status === 'void' || f.status === 'unclaimed') add('c.state = ?', f.status);
    const wide = !!f.status;
    const rows = await many<{ id: string }>(
      tx,
      `select c.id from cards.cards c where ${where} order by c.created_at desc, c.id limit ${wide ? SCAN : PAGE + 1} offset ${wide ? 0 : (f.page - 1) * PAGE}`,
      params,
    );
    const items = [];
    for (const { id } of rows) {
      const c = await loadCard(tx, id);
      if (f.status && c.status !== f.status) continue;
      items.push(c);
    }
    const start = wide ? (f.page - 1) * PAGE : 0;
    const page = items.slice(start, start + PAGE);
    const out = [];
    for (const c of page) out.push({ ...cardFacts(c), holder: await holder(tx, c.row.id, c.row.customer_ref) });
    return { items: out, page: f.page, more: items.length > start + PAGE, truncated: wide && rows.length === SCAN };
  });
}
async function holder(
  tx: Tx,
  cardId: string,
  customerRef: string | null,
): Promise<{ name: string; email: string } | null> {
  if (customerRef) {
    const c = await reservations().customer(tx, customerRef);
    return c && { name: c.name, email: maskEmail(c.email) };
  }
  const g = await maybe<{ recipient_name: string; recipient_email: string }>(
    tx,
    'select * from cards.gift_claims where card_id = $1',
    [cardId],
  );
  return g ? { name: g.recipient_name, email: maskEmail(g.recipient_email) } : null;
}

export async function cardForStaff(staff: StaffSession, cardId: string) {
  requirePermission(staff, 'cards.view');
  return transaction(async (tx) => {
    const c = await loadCard(tx, cardId);
    const detailed = staff.permissions.has('cards.issue');
    const customer = c.row.customer_ref ? await reservations().customer(tx, c.row.customer_ref) : null;
    const h = await holder(tx, cardId, c.row.customer_ref);
    return {
      ...cardFacts(c),
      origin: c.row.origin,
      claimed: c.row.state !== 'unclaimed',
      createdAt: c.row.created_at,
      // Full contact details only for people who issue and resend cards.
      holder: detailed && customer ? { name: customer.name, email: customer.email } : h,
      holds: c.holds.map((x) => ({ id: x.id, kind: x.kind, reason: x.reason, at: x.placed_at })),
      operations: await operationsOf(tx, cardId, 200),
      deliveries: await many<{
        id: string;
        kind: string;
        state: string;
        attempts: number;
        scheduled_at: Date;
        sent_at: Date | null;
        last_error: string | null;
      }>(
        tx,
        'select id, kind, state, attempts, scheduled_at, sent_at, last_error from cards.deliveries where card_id = $1 order by created_at desc limit 20',
        [cardId],
      ),
      wallets: await many<{
        provider: string;
        sync_state: string;
        retired: boolean;
        devices: number;
        last_error: string | null;
        changed_at: Date;
      }>(
        tx,
        `select p.provider, p.sync_state, p.retired_at is not null as retired, p.last_error, p.changed_at,
           (select count(*) from cards.apple_registrations r where r.pass_id = p.id) as devices
         from cards.wallet_passes p where p.card_id = $1 order by p.created_at desc`,
        [cardId],
      ),
      audit: await many<{
        id: number;
        action: string;
        actor: string;
        created_at: Date;
        details: Record<string, unknown>;
      }>(
        tx,
        `select a.id, a.action, coalesce(s.name, a.actor_kind) as actor, a.created_at, a.details from cards.audit_log a
         left join cards.staff s on a.actor_kind = 'staff' and s.id::text = a.actor_id
         where a.card_id = $1 order by a.id desc limit 100`,
        [cardId],
      ),
    };
  });
}

export async function issueOptions(staff: StaffSession, q: string) {
  requirePermission(staff, 'cards.issue');
  await limit(`customers:${staff.staffId}`, 60, 60);
  return transaction(async (tx) => {
    const r = reservations();
    const customers = q.trim().length >= 2 ? await r.searchCustomers(tx, q.trim(), 8) : [];
    const out = [];
    for (const c of customers) {
      const memberships = [];
      for (const m of await r.membershipsOf(tx, c.ref)) {
        const card = await maybe<{ id: string }>(tx, 'select id from cards.cards where entitlement_ref = $1', [m.ref]);
        memberships.push({
          ref: m.ref,
          product: m.product.name,
          visitsLeft: m.current.visitsLeft,
          visitsTotal: m.current.visitsTotal,
          endsAt: m.current.endsAt,
          cardId: card?.id ?? null,
        });
      }
      out.push({ ref: c.ref, name: c.name, email: c.email, memberships });
    }
    return { customers: out, products: await r.products(tx) };
  });
}

export interface GiftTotals {
  issued: number;
  redeemed: number;
  reversed: number;
  adjusted: number;
  voided: number;
  outstanding: number;
  unclaimed: number;
  suspended: number;
  disputed: number;
}
export async function reports(staff: StaffSession) {
  requirePermission(staff, 'cards.reports');
  const gifts = await many<GiftTotals & { promotional: boolean }>(
    pool(),
    `with m as (
       select card_id,
         sum(delta) filter (where kind = 'issue') as issued, -sum(delta) filter (where kind = 'gift') as redeemed,
         sum(delta) filter (where kind = 'reversal') as reversed, sum(delta) filter (where kind = 'adjustment') as adjusted,
         -sum(delta) filter (where kind = 'void') as voided
       from cards.operations where unit = 'eur_cent' group by card_id),
     h as (select card_id, bool_or(kind in ('dispute','refund_review')) as disputed from cards.holds where resolved_at is null group by card_id)
     select g.promotional, coalesce(sum(m.issued),0)::int as issued, coalesce(sum(m.redeemed),0)::int as redeemed,
       coalesce(sum(m.reversed),0)::int as reversed, coalesce(sum(m.adjusted),0)::int as adjusted, coalesce(sum(m.voided),0)::int as voided,
       coalesce(sum(g.balance_cents),0)::int as outstanding,
       coalesce(sum(g.balance_cents) filter (where c.state = 'unclaimed'),0)::int as unclaimed,
       coalesce(sum(g.balance_cents) filter (where h.card_id is not null and not h.disputed),0)::int as suspended,
       coalesce(sum(g.balance_cents) filter (where h.disputed),0)::int as disputed
     from cards.gift_accounts g join cards.cards c on c.id = g.card_id left join m on m.card_id = g.card_id left join h on h.card_id = g.card_id
     group by g.promotional`,
  );
  const none: GiftTotals = {
    issued: 0,
    redeemed: 0,
    reversed: 0,
    adjusted: 0,
    voided: 0,
    outstanding: 0,
    unclaimed: 0,
    suspended: 0,
    disputed: 0,
  };
  const visits = await one<{ used: number; restored: number; check_ins: number }>(
    pool(),
    `select count(*) filter (where kind = 'visit')::int as used, count(*) filter (where kind = 'reversal' and delta > 0)::int as restored,
       count(*) filter (where kind = 'check_in')::int as check_ins from cards.operations where unit = 'visit'`,
  );
  return {
    paid: gifts.find((g) => !g.promotional) ?? none,
    promotional: gifts.find((g) => g.promotional) ?? none,
    visits,
    payments: await many<{
      order_id: string;
      amount_cents: number;
      refunded_cents: number;
      disputed: boolean;
      note: string | null;
      role: string;
    }>(
      pool(),
      'select order_id, amount_cents, refunded_cents, disputed, note, role from cards.payments where needs_review order by updated_at desc limit 50',
    ),
  };
}

/** Value history as CSV. Contains numbers and references, never codes, links or contact details. */
export async function exportOperations(staff: StaffSession): Promise<string> {
  requirePermission(staff, 'cards.export');
  const rows = await many<Record<string, unknown>>(
    pool(),
    `select o.created_at, o.receipt, c.public_number, o.kind, o.unit, o.delta, o.balance_after, o.booking_ref, o.actor_kind
     from cards.operations o join cards.cards c on c.id = o.card_id order by o.seq`,
  );
  await transaction(async (tx) => {
    await tx.query(
      `insert into cards.audit_log (actor_kind, actor_id, action, details) values ('staff', $1, 'export.operations', $2)`,
      [staff.staffId, JSON.stringify({ rows: rows.length })],
    );
  });
  const head = ['time', 'receipt', 'card', 'kind', 'unit', 'change', 'balance_after', 'booking', 'actor'];
  const cell = (v: unknown) => {
    const s = v instanceof Date ? v.toISOString() : String(v ?? '');
    // A leading = + @ would run as a formula in a spreadsheet. Plain negative numbers are safe.
    const safe = /^[=+@\t\r]/.test(s) || (s.startsWith('-') && !/^-\d+$/.test(s)) ? `'${s}` : s;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return [head.join(','), ...rows.map((r) => Object.values(r).map(cell).join(','))].join('\r\n');
}

/** Turns "not found" into null for pages that render their own empty state. */
export async function orNull<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof AppError && e.status === 404) return null;
    throw e;
  }
}
