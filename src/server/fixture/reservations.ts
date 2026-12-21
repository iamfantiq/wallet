import { many, maybe, one, type Tx } from '../db';
import type { Booking, Customer, Membership, Period, Product, Reservations } from '../ports/reservations';

/**
 * Local stand-in for the booking system. It implements the same contract the real adapter must, in the
 * same database, so concurrency rules are tested with real locks. Configuration refuses it in production.
 */
const productFrom = (r: Record<string, never>): Product => ({
  code: r.code!,
  name: { lv: r.name_lv!, en: r.name_en! },
  priceCents: r.price_cents!,
  visits: r.visits!,
  minutes: r.minutes!,
  courts: r.courts!,
  validityDays: r.validity_days!,
  theme: r.theme!,
});

export function currentPeriod(periods: Period[], now = new Date()): Period {
  const inForce = periods.filter((p) => p.startsAt <= now && now < p.endsAt);
  return (
    inForce.find((p) => p.visitsLeft > 0) ?? inForce.at(-1) ?? periods.find((p) => p.startsAt > now) ?? periods.at(-1)!
  );
}

async function loadMembership(tx: Tx, ref: string, lock: boolean): Promise<Membership | null> {
  const m = await maybe<Record<string, never>>(
    tx,
    `select m.ref, m.customer_ref, p.* from fixture.memberships m join fixture.products p on p.code = m.product_code
     where m.ref = $1 ${lock ? 'for update of m' : ''}`,
    [ref],
  );
  if (!m) return null;
  const periods = (
    await many<{ starts_at: Date; ends_at: Date; visits_total: number; visits_left: number }>(
      tx,
      `select * from fixture.membership_periods where membership_ref = $1 order by starts_at`,
      [ref],
    )
  ).map((p) => ({ startsAt: p.starts_at, endsAt: p.ends_at, visitsTotal: p.visits_total, visitsLeft: p.visits_left }));
  return { ref, customerRef: m.customer_ref!, product: productFrom(m), periods, current: currentPeriod(periods) };
}

const BOOKING = `select b.*, u.membership_ref as taken_from from fixture.bookings b
  left join fixture.visit_uses u on u.usage_ref = b.ref and u.restored_at is null`;
const bookingFrom = (r: Record<string, never>): Booking => ({
  ref: r.ref!,
  venueId: r.venue_id!,
  customerRef: r.customer_ref!,
  court: r.court!,
  courtName: r.court_name!,
  xlOfferedToPro: r.xl_offered_to_pro!,
  kind: r.kind!,
  startsAt: r.starts_at!,
  minutes: r.minutes!,
  priceCents: r.price_cents!,
  paidCents: r.paid_cents!,
  state: r.state!,
  checkedInAt: r.checked_in_at ?? null,
  visitTakenFrom: r.taken_from ?? null,
});

export const fixtureReservations: Reservations = {
  name: 'fixture',
  async products(tx) {
    return (await many<Record<string, never>>(tx, 'select * from fixture.products order by price_cents')).map(
      productFrom,
    );
  },
  async customer(tx, ref) {
    return (await maybe<Customer>(tx, 'select * from fixture.customers where ref = $1', [ref])) ?? null;
  },
  async customerByEmail(tx, email) {
    return (await maybe<Customer>(tx, 'select * from fixture.customers where email = lower($1)', [email])) ?? null;
  },
  async searchCustomers(tx, text, limit) {
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    return many<Customer>(
      tx,
      'select * from fixture.customers where name ilike $1 or email ilike $1 or phone like $1 order by name limit $2',
      [like, limit],
    );
  },
  async ensureCustomer(tx, { email, name, phone }) {
    await tx.query(
      'insert into fixture.customers (name, email, phone) values ($1, lower($2), $3) on conflict (email) do nothing',
      [name, email, phone ?? null],
    );
    return one<Customer>(tx, 'select * from fixture.customers where email = lower($1)', [email]);
  },

  membership: (tx, ref, opts) => loadMembership(tx, ref, !!opts?.lock),
  async membershipsOf(tx, customerRef) {
    const refs = await many<{ ref: string }>(
      tx,
      'select ref from fixture.memberships where customer_ref = $1 order by created_at, ref',
      [customerRef],
    );
    const out: Membership[] = [];
    for (const { ref } of refs) out.push((await loadMembership(tx, ref, false))!);
    return out;
  },
  async createMembership(tx, i) {
    const { ref } = await one<{ ref: string }>(
      tx,
      'insert into fixture.memberships (customer_ref, product_code, purchase_ref) values ($1,$2,$3) returning ref',
      [i.customerRef, i.productCode, i.purchaseRef],
    );
    return this.addPeriod(tx, {
      membershipRef: ref,
      startsAt: i.startsAt,
      endsAt: i.endsAt,
      requestRef: i.purchaseRef,
    });
  },
  async addPeriod(tx, i) {
    await tx.query(
      `insert into fixture.membership_periods (membership_ref, starts_at, ends_at, visits_total, visits_left, request_ref)
       select m.ref, $2, $3, p.visits, p.visits, $4 from fixture.memberships m
       join fixture.products p on p.code = m.product_code where m.ref = $1`,
      [i.membershipRef, i.startsAt, i.endsAt, i.requestRef],
    );
    return (await loadMembership(tx, i.membershipRef, false))!;
  },

  async bookingsFor(tx, customerRef, from, to) {
    return (
      await many<Record<string, never>>(
        tx,
        `${BOOKING} where b.customer_ref = $1 and b.starts_at >= $2 and b.starts_at < $3 order by b.starts_at, b.ref`,
        [customerRef, from, to],
      )
    ).map(bookingFrom);
  },
  async booking(tx, ref, opts) {
    // Lock first, then read: the joined usage must reflect whatever the lock waited for.
    if (opts?.lock) await tx.query('select 1 from fixture.bookings where ref = $1 for update', [ref]);
    const r = await maybe<Record<string, never>>(tx, `${BOOKING} where b.ref = $1`, [ref]);
    return r ? bookingFrom(r) : null;
  },
  async useVisit(tx, { membershipRef, usageRef }) {
    const m = (await loadMembership(tx, membershipRef, true))!;
    const period = await maybe<{ id: string; visits_left: number }>(
      tx,
      `select id, visits_left from fixture.membership_periods
       where membership_ref = $1 and starts_at = $2 and visits_left > 0 order by created_at limit 1`,
      [membershipRef, m.current.startsAt],
    );
    if (!period) return { taken: false, visitsLeft: m.current.visitsLeft };
    const ins = await tx.query(
      `insert into fixture.visit_uses (membership_ref, period_id, usage_ref) values ($1,$2,$3)
       on conflict (usage_ref) where restored_at is null do nothing`,
      [membershipRef, period.id, usageRef],
    );
    if (!ins.rowCount) return { taken: false, visitsLeft: m.current.visitsLeft };
    await tx.query('update fixture.membership_periods set visits_left = visits_left - 1 where id = $1', [period.id]);
    return { taken: true, visitsLeft: m.current.visitsLeft - 1 };
  },
  async restoreVisit(tx, { membershipRef, usageRef }) {
    await loadMembership(tx, membershipRef, true);
    const use = await maybe<{ period_id: string }>(
      tx,
      `update fixture.visit_uses set restored_at = now()
       where usage_ref = $1 and membership_ref = $2 and restored_at is null returning period_id`,
      [usageRef, membershipRef],
    );
    if (use)
      await tx.query('update fixture.membership_periods set visits_left = visits_left + 1 where id = $1', [
        use.period_id,
      ]);
    return { restored: !!use, visitsLeft: (await loadMembership(tx, membershipRef, false))!.current.visitsLeft };
  },
  async checkIn(tx, ref) {
    await tx.query('update fixture.bookings set checked_in_at = now() where ref = $1', [ref]);
  },
  async undoCheckIn(tx, ref) {
    await tx.query('update fixture.bookings set checked_in_at = null where ref = $1', [ref]);
  },
  async addPayment(tx, i) {
    await tx.query(
      'insert into fixture.booking_payments (settlement_ref, booking_ref, amount_cents) values ($1,$2,$3)',
      [i.settlementRef, i.bookingRef, i.amountCents],
    );
    await tx.query('update fixture.bookings set paid_cents = paid_cents + $2 where ref = $1', [
      i.bookingRef,
      i.amountCents,
    ]);
  },
  async reversePayment(tx, settlementRef) {
    const p = await maybe<{ booking_ref: string; amount_cents: number }>(
      tx,
      `update fixture.booking_payments set reversed_at = now() where settlement_ref = $1 and reversed_at is null
       returning booking_ref, amount_cents`,
      [settlementRef],
    );
    if (p)
      await tx.query('update fixture.bookings set paid_cents = paid_cents - $2 where ref = $1', [
        p.booking_ref,
        p.amount_cents,
      ]);
  },
};

/** The booking system's own paths, used by tests to prove both sides agree on one consumption. */
export async function fixtureBookWithMembership(tx: Tx, bookingRef: string, membershipRef: string) {
  return fixtureReservations.useVisit(tx, { membershipRef, usageRef: bookingRef });
}
export async function fixtureCancelBooking(tx: Tx, bookingRef: string) {
  const use = await maybe<{ membership_ref: string }>(
    tx,
    'select membership_ref from fixture.visit_uses where usage_ref = $1 and restored_at is null',
    [bookingRef],
  );
  if (use) await fixtureReservations.restoreVisit(tx, { membershipRef: use.membership_ref, usageRef: bookingRef });
  await tx.query(`update fixture.bookings set state = 'cancelled' where ref = $1`, [bookingRef]);
}
