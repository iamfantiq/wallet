import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { overrideEnv } from '@/config/env';
import { addDays } from '@/lib/time';
import { closePool, one, pool, transaction } from '@/server/db';
import { cardAction, reportLost, reverseOperation } from '@/server/cards/manage';
import { ensureMembershipCard, issueCard, renewMembership } from '@/server/cards/issue';
import {
  createDeskSale,
  inspect,
  ownerCodeForAccount,
  prepare,
  redeem,
  redemptionByKey,
  sendOwnerCode,
} from '@/server/cards/redeem';
import { cardForStaff, exportOperations, listCards, myCard, myCards, reports } from '@/server/cards/queries';
import { fixtureBookWithMembership, fixtureCancelBooking, fixtureReservations } from '@/server/fixture/reservations';
import { applePassFor } from '@/server/providers/apple/service';
import {
  booking,
  bookingRow,
  card,
  code,
  customer,
  gift,
  key,
  left,
  mailsTo,
  member,
  ops,
  passJson,
  qrOf,
  reset,
  staff,
  today,
  VENUE,
  visit,
} from '../support/kit';

beforeEach(reset);
afterAll(closePool);
const attest = { personMatches: true } as const;

describe('issuing', () => {
  it('01: two Base M cards have separate identities and eight visits each', async () => {
    const c = await customer();
    const a = await member('base-m', c);
    const b = await member('base-m', c);
    expect(a.cardId).not.toBe(b.cardId);
    expect(a.qr).not.toBe(b.qr);
    const [ca, cb] = [await card(a.cardId), await card(b.cardId)];
    expect([ca.left, cb.left]).toEqual([8, 8]);
    expect(ca.memberNumber).toBe(cb.memberNumber);
    expect(ca.memberNumber).toMatch(/^PB-\d{6}$/);
    expect(ca.row.public_number).not.toBe(cb.row.public_number);
  });
  it('02: reopening and saving again returns the same pass and the same value', async () => {
    const m = await member();
    const first = passJson(await applePassFor(m.session, m.cardId));
    const again = passJson(await applePassFor(m.session, m.cardId));
    expect(again.serialNumber).toBe(first.serialNumber);
    expect(await left(m.cardId)).toBe(8);
    expect(await ops(m.cardId)).toHaveLength(1);
    const r = await transaction((tx) => ensureMembershipCard(tx, m.membershipRef, 'lv'));
    expect(r).toEqual({ cardId: m.cardId, created: false });
  });
  it('links an existing membership without granting visits, and only once', async () => {
    const c = await customer();
    const mgr = await staff('manager');
    const m = await transaction((tx) =>
      fixtureReservations.createMembership(tx, {
        customerRef: c.customerRef,
        productCode: 'base-m',
        startsAt: new Date(Date.now() - 1000),
        endsAt: new Date(Date.now() + 1e9),
        purchaseRef: key(),
      }),
    );
    const input = { kind: 'link', membershipRef: m.ref, locale: 'lv', sendEmail: true } as const;
    const r = await issueCard(mgr, input, key());
    expect((await ops(r.result.cardId))[0]).toMatchObject({ kind: 'issue', delta: 0, balance_after: 8 });
    expect(await code(issueCard(mgr, input, key()))).toBe('ALREADY_ISSUED');
  });
  it('a sale reference works once, a repeated request returns the first card, and concurrent requests agree', async () => {
    const mgr = await staff('manager');
    const input = (reference: string) =>
      ({
        kind: 'membership',
        customer: { email: 'new@customer.test', name: 'Jaunā Persona' },
        productCode: 'pro',
        startDate: today(),
        basis: { type: 'sale', reference },
        locale: 'lv',
        sendEmail: false,
      }) as const;
    const k = key();
    const [a, b] = await Promise.all([issueCard(mgr, input('R-1'), k), issueCard(mgr, input('R-1'), k)]);
    expect(a.result.cardId).toBe(b.result.cardId);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(await code(issueCard(mgr, input('r-1'), key()))).toBe('ALREADY_ISSUED');
    expect(await code(issueCard(mgr, input('R-2'), k))).toBe('IDEMPOTENCY_MISMATCH');
    // The same receipt cannot pay for a renewal either.
    expect(
      await code(
        renewMembership(
          mgr,
          a.result.cardId,
          { startDate: addDays(today(), 90), basis: { type: 'sale', reference: 'R-1' } },
          key(),
        ),
      ),
    ).toBe('ALREADY_ISSUED');
  });
});

describe('reception', () => {
  it('03 + 04: scanning changes nothing, confirming takes exactly one visit', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    for (let i = 0; i < 5; i++) {
      const v = await inspect(s, { qr: m.qr });
      expect(v.card.left).toBe(8);
      expect(v.bookings[0]).toMatchObject({ ref: b, action: 'visit', problem: null });
    }
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    expect(c).toMatchObject({ action: 'visit', before: 8, after: 7 });
    expect(await left(m.cardId)).toBe(8);
    const r = await redeem(s, c.confirmationId, key());
    expect(r.result).toMatchObject({ before: 8, after: 7, bookingRef: b });
    expect(await left(m.cardId)).toBe(7);
    expect((await ops(m.cardId)).map((o) => o.kind)).toEqual(['issue', 'visit']);
    expect((await bookingRow(b))!.checkedInAt).not.toBeNull();
  });
  it('05: a retry with the same key returns the original receipt, even after the balance moved on', async () => {
    const m = await member();
    const s = await staff();
    const b1 = await booking(m.session);
    const b2 = await booking(m.session, { hour: 20 });
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b1 }, owner: attest });
    const k = key();
    const first = await redeem(s, c.confirmationId, k);
    await visit(s, m.qr, b2);
    const again = await redeem(s, c.confirmationId, k);
    expect(again).toEqual({ replayed: true, result: first.result });
    expect(await left(m.cardId)).toBe(6);
    expect((await redemptionByKey(s, k))?.receipt).toBe(first.result.receipt);
    expect(await redemptionByKey(s, key())).toBeNull();
    const other = await prepare(s, {
      source: { qr: m.qr },
      target: { bookingRef: await booking(m.session) },
      owner: attest,
    });
    expect(await code(redeem(s, other.confirmationId, k))).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('05: parallel submissions of one confirmation take one visit', async () => {
    const m = await member();
    const s = await staff();
    const c = await prepare(s, {
      source: { qr: m.qr },
      target: { bookingRef: await booking(m.session) },
      owner: attest,
    });
    const k = key();
    const same = await Promise.all(Array.from({ length: 6 }, () => redeem(s, c.confirmationId, k)));
    expect(new Set(same.map((r) => r.result.receipt)).size).toBe(1);
    expect(await code(redeem(s, c.confirmationId, key()))).toBe('STALE_CONFIRMATION');
    expect(await left(m.cardId)).toBe(7);
  });
  it('06: two desks confirming the same booking use one visit', async () => {
    const m = await member();
    const b = await booking(m.session);
    const desks = await Promise.all([staff(), staff(), staff(), staff()]);
    const ready = await Promise.all(
      desks.map((s) => prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest })),
    );
    const out = await Promise.all(desks.map((s, i) => code(redeem(s, ready[i]!.confirmationId, key()))));
    expect(out.filter((x) => x === 'OK')).toHaveLength(1);
    expect(out.filter((x) => x === 'ALREADY_CHECKED_IN')).toHaveLength(3);
    expect(await left(m.cardId)).toBe(7);
  });
  it('06: a booking that already used its visit is only checked in', async () => {
    const m = await member();
    const b = await booking(m.session);
    await transaction((tx) => fixtureBookWithMembership(tx, b, m.membershipRef));
    expect(await left(m.cardId)).toBe(7);
    const s = await staff();
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    expect(c).toMatchObject({ action: 'check_in', before: 7, after: 7 });
    await redeem(s, c.confirmationId, key());
    expect(await left(m.cardId)).toBe(7);
  });
  it('06: the booking system taking the visit between preview and confirmation cannot double it', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    await transaction((tx) => fixtureBookWithMembership(tx, b, m.membershipRef));
    expect(await code(redeem(s, c.confirmationId, key()))).toBe('STALE_CONFIRMATION');
    expect(await left(m.cardId)).toBe(7);
  });
  it('07: concurrent use of the last visit succeeds once', async () => {
    const m = await member();
    await pool().query('update fixture.membership_periods set visits_left = 1');
    const s = await staff();
    const targets = await Promise.all([1, 2, 3, 4, 5].map(() => booking(m.session)));
    const ready = await Promise.all(
      targets.map((bookingRef) => prepare(s, { source: { qr: m.qr }, target: { bookingRef }, owner: attest })),
    );
    const out = await Promise.all(ready.map((c) => code(redeem(s, c.confirmationId, key()))));
    expect(out.filter((x) => x === 'OK')).toHaveLength(1);
    expect(await left(m.cardId)).toBe(0);
    expect(
      await code(prepare(s, { source: { qr: m.qr }, target: { bookingRef: await booking(m.session) }, owner: attest })),
    ).toBe('INSUFFICIENT_BALANCE');
  });
  it('09: refuses with the right reason and leaves the balance alone', async () => {
    const m = await member();
    const s = await staff();
    const mgr = await staff('manager');
    const tryIt = async (b: string) =>
      code(prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest }));
    expect(await tryIt(await booking(m.session, { court: 'XL' }))).toBe('WRONG_COURT');
    expect(await tryIt(await booking(m.session, { court: '3X3' }))).toBe('WRONG_COURT');
    expect(await tryIt(await booking(m.session, { minutes: 90 }))).toBe('WRONG_DURATION');
    expect(await tryIt(await booking(m.session, { kind: 'group_training' }))).toBe('NEEDS_REVIEW');
    expect(await tryIt(await booking(m.session, { dayOffset: 1 }))).toBe('NOT_ALLOWED_NOW');
    expect(await tryIt(await booking(await customer()))).toBe('WRONG_MEMBER');
    const b = await booking(m.session);
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    await cardAction(mgr, m.cardId, { action: 'suspend', reason: 'Pārbaude' }, key());
    expect(await code(redeem(s, c.confirmationId, key()))).toBe('FROZEN');
    expect(await tryIt(b)).toBe('FROZEN');
    const hold = (await card(m.cardId)).holds[0]!;
    await cardAction(mgr, m.cardId, { action: 'resume', holdId: hold.id, reason: 'Viss kārtībā' }, key());
    // The old preview was made before the freeze, so it stays unusable.
    expect(await code(redeem(s, c.confirmationId, key()))).toBe('STALE_CONFIRMATION');
    const d = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    await pool().query(`update cards.confirmations set expires_at = now() - interval '1 second' where id = $1`, [
      d.confirmationId,
    ]);
    expect(await code(redeem(s, d.confirmationId, key()))).toBe('STALE_CONFIRMATION');
    await pool().query(
      `update fixture.membership_periods set starts_at = now() - interval '61 days', ends_at = now() - interval '1 day'`,
    );
    expect(await tryIt(b)).toBe('EXPIRED');
    expect(await left(m.cardId)).toBe(8);
  });
  it('09: Pro needs the XL court to be offered', async () => {
    const m = await member('pro');
    const s = await staff();
    const no = await booking(m.session, { court: 'XL', minutes: 90 });
    const yes = await booking(m.session, { court: 'XL', minutes: 90, xlOffered: true });
    expect(await code(prepare(s, { source: { qr: m.qr }, target: { bookingRef: no }, owner: attest }))).toBe(
      'NEEDS_REVIEW',
    );
    expect((await visit(s, m.qr, yes)).result.after).toBe(19);
  });
  it('takes a walk-in visit once under its own reference', async () => {
    const m = await member();
    const s = await staff();
    const { saleId } = (await createDeskSale(s, { kind: 'visit', cardId: m.cardId, court: 'M', minutes: 60 }, key()))
      .result;
    const c = await prepare(s, { source: { qr: m.qr }, target: { saleId }, owner: attest });
    await redeem(s, c.confirmationId, key());
    expect(await left(m.cardId)).toBe(7);
    expect(await code(prepare(s, { source: { qr: m.qr }, target: { saleId }, owner: attest }))).toBe(
      'ALREADY_CHECKED_IN',
    );
  });
  it('20 + 21: a number is not enough, a code from the owner is', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    const source = { cardId: m.cardId };
    expect((await inspect(s, source)).nameToCheck).toBeNull();
    expect(await code(prepare(s, { source, target: { bookingRef: b }, owner: attest }))).toBe('OWNER_CHECK_REQUIRED');
    expect(await code(prepare(s, { source, target: { bookingRef: b }, owner: { code: '000000' } }))).toBe(
      'OWNER_CHECK_REQUIRED',
    );
    await sendOwnerCode(s, m.cardId);
    const sent = /\b(\d{6})\b/.exec((await mailsTo(m.session.email)).at(-1)!.body)![1]!;
    const c = await prepare(s, { source, target: { bookingRef: b }, owner: { code: sent } });
    expect((await redeem(s, c.confirmationId, key())).result.after).toBe(7);
    expect(
      await code(prepare(s, { source, target: { bookingRef: await booking(m.session) }, owner: { code: sent } })),
    ).toBe('OWNER_CHECK_REQUIRED');
  });
  it('21: codes are limited to a few guesses', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    const { code: real } = await ownerCodeForAccount(m.session, m.cardId);
    const wrong = real === '111111' ? '222222' : '111111';
    const out = [];
    for (let i = 0; i < 12; i++)
      out.push(
        await code(prepare(s, { source: { cardId: m.cardId }, target: { bookingRef: b }, owner: { code: wrong } })),
      );
    expect(out.at(-1)).toBe('RATE_LIMITED');
    expect(
      await code(prepare(s, { source: { cardId: m.cardId }, target: { bookingRef: b }, owner: { code: real } })),
    ).toBe('RATE_LIMITED');
  });
  it('21: unknown and foreign codes are refused', async () => {
    const s = await staff();
    for (const qr of ['PB-000001', 'https://evil.test', `PBCARD1:${'x'.repeat(43)}`])
      expect(await code(inspect(s, { qr }))).toBe('UNKNOWN_CODE');
  });
  it('stops every debit in an emergency but still shows cards', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    const c = await prepare(s, { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest });
    overrideEnv({ CARDS_REDEMPTION_PAUSED: true });
    try {
      expect(await code(redeem(s, c.confirmationId, key()))).toBe('REDEMPTION_PAUSED');
      expect((await myCards(m.session))[0]!.left).toBe(8);
    } finally {
      overrideEnv({ CARDS_REDEMPTION_PAUSED: false });
    }
  });
});

describe('corrections', () => {
  it('10: a visit is restored once, whoever asks and however often', async () => {
    const m = await member();
    const b = await booking(m.session);
    const s = await staff();
    const mgr = await staff('manager');
    const r = await visit(s, m.qr, b);
    const out = await Promise.all(
      [1, 2, 3].map(() => code(reverseOperation(mgr, r.result.operationId, { reason: 'Kļūda' }, key()))),
    );
    expect(out.sort()).toEqual(['ALREADY_REVERSED', 'ALREADY_REVERSED', 'OK']);
    expect(await left(m.cardId)).toBe(8);
    await transaction((tx) => fixtureCancelBooking(tx, b));
    expect(await left(m.cardId)).toBe(8);
  });
  it('10: a visit already returned by a cancellation is not returned again', async () => {
    const m = await member();
    const b = await booking(m.session);
    const r = await visit(await staff(), m.qr, b);
    await transaction((tx) => fixtureCancelBooking(tx, b));
    expect(await left(m.cardId)).toBe(8);
    expect(await code(reverseOperation(await staff('manager'), r.result.operationId, { reason: 'Kļūda' }, key()))).toBe(
      'ALREADY_REVERSED',
    );
    expect(await left(m.cardId)).toBe(8);
  });
  it('10: cancelling and reversing at the same moment restores one visit', async () => {
    const m = await member();
    const b = await booking(m.session);
    const r = await visit(await staff(), m.qr, b);
    const mgr = await staff('manager');
    await Promise.all([
      transaction((tx) => fixtureCancelBooking(tx, b)),
      code(reverseOperation(mgr, r.result.operationId, { reason: 'Kļūda' }, key())),
    ]);
    expect(await left(m.cardId)).toBe(8);
  });
  it('history cannot be edited or deleted', async () => {
    const m = await member();
    await expect(pool().query('update cards.operations set delta = 5 where card_id = $1', [m.cardId])).rejects.toThrow(
      /immutable/,
    );
    await expect(pool().query('delete from cards.operations')).rejects.toThrow(/immutable/);
    await cardAction(await staff('manager'), m.cardId, { action: 'suspend', reason: 'x' }, key());
    await expect(pool().query('delete from cards.audit_log')).rejects.toThrow(/immutable/);
  });
});

describe('renewal and replacement', () => {
  it('11: renewing keeps the member number and pass, and keeps what is left', async () => {
    const m = await member();
    const mgr = await staff('manager');
    const before = passJson(await applePassFor(m.session, m.cardId));
    const numbers = await card(m.cardId);
    const sale = (reference: string, startDate: string) =>
      renewMembership(mgr, m.cardId, { startDate, basis: { type: 'sale', reference } }, key());
    expect(await code(sale('N-0', addDays(today(), 30)))).toBe('OVERLAPPING_PERIOD');
    await sale('N-1', addDays(today(), 60));
    const after = await card(m.cardId);
    expect(after.left).toBe(8);
    expect(after.next?.visits).toBe(8);
    expect([after.memberNumber, after.row.public_number]).toEqual([numbers.memberNumber, numbers.row.public_number]);
    const pass = passJson(await applePassFor(m.session, m.cardId));
    expect(pass.serialNumber).toBe(before.serialNumber);
    // Sixty days later the new period is the one in force, and the old one is still on record.
    await pool().query(
      `update fixture.membership_periods set starts_at = starts_at - interval '61 days', ends_at = ends_at - interval '61 days'`,
    );
    expect(await card(m.cardId)).toMatchObject({ left: 8, total: 8, status: 'active' });
    expect((await transaction((tx) => fixtureReservations.membership(tx, m.membershipRef)))!.periods).toHaveLength(2);
  });
  it('11: an exhausted period can be overlapped only when the operator allows it', async () => {
    const m = await member();
    const mgr = await staff('manager');
    await pool().query('update fixture.membership_periods set visits_left = 0');
    const renew = () =>
      renewMembership(mgr, m.cardId, { startDate: today(), basis: { type: 'sale', reference: 'E-1' } }, key());
    expect(await code(renew())).toBe('OVERLAPPING_PERIOD');
    overrideEnv({ RENEW_WHEN_EXHAUSTED: true });
    try {
      await renew();
    } finally {
      overrideEnv({ RENEW_WHEN_EXHAUSTED: false });
    }
    expect(await left(m.cardId)).toBe(8);
  });
  it('11: a frozen card stays frozen after a renewal', async () => {
    const m = await member();
    const mgr = await staff('manager');
    await reportLost(m.session, m.cardId);
    await renewMembership(
      mgr,
      m.cardId,
      { startDate: addDays(today(), 60), basis: { type: 'sale', reference: 'F-1' } },
      key(),
    );
    expect((await card(m.cardId)).status).toBe('frozen');
  });
  it('12: replacing kills the old code at once and keeps everything else', async () => {
    const m = await member();
    const s = await staff();
    const mgr = await staff('manager');
    await visit(s, m.qr, await booking(m.session));
    const pending = await prepare(s, {
      source: { qr: m.qr },
      target: { bookingRef: await booking(m.session) },
      owner: attest,
    });
    await cardAction(mgr, m.cardId, { action: 'replace', reason: 'Nozaudēts telefons' }, key());
    expect(await code(inspect(s, { qr: m.qr }))).toBe('REVOKED');
    expect(await code(redeem(s, pending.confirmationId, key()))).toBe('REVOKED');
    const fresh = await qrOf(m.cardId);
    expect(fresh).not.toBe(m.qr);
    expect((await inspect(s, { qr: fresh })).card.left).toBe(7);
  });
});

describe('access', () => {
  it('20: customers see only their own cards', async () => {
    const m = await member();
    const stranger = await customer();
    expect(await myCards(stranger)).toEqual([]);
    expect(await code(myCard(stranger, m.cardId))).toBe('NOT_FOUND');
    expect(await code(applePassFor(stranger, m.cardId))).toBe('NOT_FOUND');
    expect(await code(reportLost(stranger, m.cardId))).toBe('NOT_FOUND');
    expect(await code(ownerCodeForAccount(stranger, m.cardId))).toBe('NOT_FOUND');
  });
  it('20: reception cannot manage, managers need grants for the sensitive parts, other venues are out', async () => {
    const m = await member();
    const g = await gift();
    const rec = await staff();
    const mgr = await staff('manager');
    expect(await code(cardAction(rec, m.cardId, { action: 'suspend', reason: 'x' }, key()))).toBe('FORBIDDEN');
    expect(await code(cardAction(rec, m.cardId, { action: 'replace', reason: 'x' }, key()))).toBe('FORBIDDEN');
    expect(await code(reports(rec))).toBe('FORBIDDEN');
    expect(await code(exportOperations(mgr))).toBe('FORBIDDEN');
    expect(await code(cardAction(mgr, g.cardId, { action: 'adjust', deltaCents: -100, reason: 'x' }, key()))).toBe(
      'FORBIDDEN',
    );
    const elsewhere = await staff('manager', [], ['other-arena']);
    expect(await code(inspect(elsewhere, { qr: m.qr }))).toBe('FORBIDDEN');
    expect(await code(listCards(elsewhere, { page: 1 }))).toBe('FORBIDDEN');
    expect((await cardForStaff(rec, m.cardId)).holder!.email).toMatch(/•••/);
  });
  it("20: one desk cannot submit another desk's confirmation", async () => {
    const m = await member();
    const [a, b] = [await staff(), await staff()];
    const c = await prepare(a, {
      source: { qr: m.qr },
      target: { bookingRef: await booking(m.session) },
      owner: attest,
    });
    expect(await code(redeem(b, c.confirmationId, key()))).toBe('NOT_FOUND');
  });
  it('a booking at another venue is refused', async () => {
    const m = await member();
    const b = await booking(m.session);
    await pool().query(`update fixture.bookings set venue_id = 'other-arena' where ref = $1`, [b]);
    expect(await code(prepare(await staff(), { source: { qr: m.qr }, target: { bookingRef: b }, owner: attest }))).toBe(
      'WRONG_VENUE',
    );
    expect(VENUE()).toBe('proballer-arena');
  });
  it('finds cards by number, name, email and phone, page by page', async () => {
    const mgr = await staff('manager');
    const c = await customer('Kārlis Ērglis', 'karlis@customer.test');
    await pool().query(`update fixture.customers set phone = '+37129999999' where ref = $1`, [c.customerRef]);
    const m = await member('base-m', c);
    for (let i = 0; i < 27; i++) await member();
    const number = (await card(m.cardId)).row.public_number;
    for (const q of [number, 'Ērglis', 'karlis@', '9999999']) {
      const r = await listCards(mgr, { q, page: 1 });
      expect(r.items.map((x) => x.id)).toEqual([m.cardId]);
    }
    const p1 = await listCards(mgr, { page: 1 });
    const p2 = await listCards(mgr, { page: 2 });
    expect([p1.items.length, p1.more, p2.items.length, p2.more]).toEqual([25, true, 3, false]);
    expect((await listCards(mgr, { status: 'frozen', page: 1 })).items).toEqual([]);
  });
  it('22: with the booking system disconnected, nothing is debited or issued', async () => {
    const m = await member();
    const s = await staff();
    overrideEnv({ RESERVATIONS_ADAPTER: 'disabled' });
    try {
      expect(await code(inspect(s, { qr: m.qr }))).toBe('INTEGRATION_UNAVAILABLE');
      expect(await code(transaction((tx) => ensureMembershipCard(tx, m.membershipRef, 'lv')))).toBe(
        'INTEGRATION_UNAVAILABLE',
      );
    } finally {
      overrideEnv({ RESERVATIONS_ADAPTER: 'fixture' });
    }
    expect(await left(m.cardId)).toBe(8);
  });
  it('22: a booking made, used and cancelled without cards never touches this module', async () => {
    const c = await customer();
    const m = await transaction((tx) =>
      fixtureReservations.createMembership(tx, {
        customerRef: c.customerRef,
        productCode: 'base-m',
        startsAt: new Date(Date.now() - 1000),
        endsAt: new Date(Date.now() + 1e9),
        purchaseRef: key(),
      }),
    );
    const b = await booking(c);
    await transaction((tx) => fixtureBookWithMembership(tx, b, m.ref));
    await transaction((tx) => fixtureCancelBooking(tx, b));
    expect((await transaction((tx) => fixtureReservations.membership(tx, m.ref)))!.current.visitsLeft).toBe(8);
    expect(
      await one(
        pool(),
        'select (select count(*) from cards.cards) + (select count(*) from cards.operations) + (select count(*) from cards.outbox) as n',
      ),
    ).toEqual({ n: 0 });
  });
});
