import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideEnv } from '@/config/env';
import { randomToken } from '@/lib/crypto';
import { closePool, many, one, pool } from '@/server/db';
import {
  acceptPaymentEvent,
  claimGift,
  orderForBuyer,
  orderInput,
  processPaymentEvent,
  renewClaimLink,
  startCheckout,
  viewClaim,
  type OrderInput,
} from '@/server/cards/gifts';
import { batchInput, issueBatch } from '@/server/cards/batch';
import { cardAction, reverseOperation } from '@/server/cards/manage';
import { createDeskSale, ownerCodeForAccount, prepare, redeem } from '@/server/cards/redeem';
import { exportOperations, reports } from '@/server/cards/queries';
import { reconcile } from '@/server/cards/health';
import { retryFailed, runJobs } from '@/server/jobs';
import { setMailer } from '@/server/providers/mail';
import { payments } from '@/server/providers/payments';
import { signSimulated, simulate, type SimulatedOutcome } from '@/server/providers/payments/simulated';
import {
  booking,
  bookingRow,
  card,
  claimTokenFor,
  code,
  customer,
  gift,
  key,
  left,
  mailsTo,
  ops,
  pay,
  reset,
  staff,
} from '../support/kit';

beforeEach(reset);
afterEach(() => setMailer(undefined));
afterAll(closePool);

const input = (o: Partial<OrderInput> = {}): OrderInput =>
  orderInput.parse({
    amountCents: 5000,
    design: 'orange',
    buyerEmail: 'buyer@customer.test',
    recipientName: 'Žanete Ķēniņa',
    recipientEmail: 'friend@customer.test',
    senderName: 'Ģirts',
    message: 'Daudz laimes! <b>Spēlē</b>',
    delivery: { when: 'now' },
    termsVersion: 't1',
    locale: 'lv',
    ...o,
  });
async function order(o: Partial<OrderInput> = {}) {
  const buyer = randomToken();
  const k = key();
  const r = await startCheckout(input(o), buyer, k, 'ip');
  return { ...r, buyer, key: k, session: r.url.split('/').at(-1)! };
}
/** Sends the provider's signed event through the same verification the webhook uses. */
async function send(session: string, outcome: SimulatedOutcome, times = 1) {
  const e = await simulate(session, outcome);
  const event = payments().readEvent(e.body, e.signature);
  const out = [];
  for (let i = 0; i < times; i++) out.push(await acceptPaymentEvent(event));
  await runJobs();
  return out;
}
const row = (id: string) =>
  one<{ payment_state: string; card_id: string | null }>(pool(), 'select * from cards.orders where id = $1', [id]);
const count = async (t: string) => (await one<{ n: number }>(pool(), `select count(*) as n from ${t}`)).n;

describe('using a gift', () => {
  it('08: 50 − 22 − 22 − 6 leaves nothing, and a further use is refused', async () => {
    const g = await gift(5000);
    const s = await staff();
    const seen = [];
    for (const cents of [2200, 2200, 600])
      seen.push((await pay(s, g.qr, await booking(g.session, { priceCents: cents }), cents)).result.after);
    expect(seen).toEqual([2800, 600, 0]);
    expect(await code(pay(s, g.qr, await booking(g.session), 100))).toBe('INSUFFICIENT_BALANCE');
    expect((await ops(g.cardId)).map((o) => o.delta)).toEqual([5000, -2200, -2200, -600]);
  });
  it('07: concurrent payments never overspend the card or overpay the booking', async () => {
    const g = await gift(2200);
    const s = await staff();
    const refs = await Promise.all([1, 2, 3, 4].map(() => booking(g.session, { priceCents: 2200 })));
    const ready = await Promise.all(
      refs.map((bookingRef) =>
        prepare(s, { source: { qr: g.qr }, target: { bookingRef }, amountCents: 2200, owner: { personMatches: true } }),
      ),
    );
    const out = await Promise.all(ready.map((c) => code(redeem(s, c.confirmationId, key()))));
    expect(out.filter((x) => x === 'OK')).toHaveLength(1);
    expect(await left(g.cardId)).toBe(0);
    expect((await Promise.all(refs.map(bookingRow))).reduce((n, b) => n + b!.paidCents, 0)).toBe(2200);
  });
  it('07: two gifts cannot pay the same booking twice', async () => {
    const who = await customer();
    const [a, b] = [await gift(5000, who), await gift(5000, who)];
    const ref = await booking(who, { priceCents: 2200 });
    const s = await staff();
    const ready = await Promise.all(
      [a, b].map((g) =>
        prepare(s, {
          source: { qr: g.qr },
          target: { bookingRef: ref },
          amountCents: 2200,
          owner: { personMatches: true },
        }),
      ),
    );
    const out = await Promise.all(ready.map((c) => code(redeem(s, c.confirmationId, key()))));
    expect(out.filter((x) => x === 'OK')).toHaveLength(1);
    expect((await left(a.cardId)) + (await left(b.cardId))).toBe(7800);
  });
  it('a part payment leaves the booking unpaid by the exact rest', async () => {
    const g = await gift(1000);
    const s = await staff();
    const ref = await booking(g.session, { court: '3X3', priceCents: 5000 });
    expect(
      await code(
        prepare(s, {
          source: { qr: g.qr },
          target: { bookingRef: ref },
          amountCents: 5000,
          owner: { personMatches: true },
        }),
      ),
    ).toBe('INSUFFICIENT_BALANCE');
    const r = await pay(s, g.qr, ref, 1000);
    expect(r.result.stillDueCents).toBe(4000);
    const b = (await bookingRow(ref))!;
    expect([b.paidCents, b.priceCents, b.checkedInAt]).toEqual([1000, 5000, null]);
  });
  it('refuses more than is due', async () => {
    const g = await gift(5000);
    expect(await code(pay(await staff(), g.qr, await booking(g.session, { priceCents: 2200 }), 2300))).toBe(
      'AMOUNT_TOO_HIGH',
    );
  });
  it("21: a copied QR alone cannot pay for someone else, the owner's code can", async () => {
    const g = await gift(5000);
    const s = await staff();
    const thief = await customer();
    const ref = await booking(thief);
    expect(await code(pay(s, g.qr, ref, 2200))).toBe('OWNER_CHECK_REQUIRED');
    const { saleId } = (await createDeskSale(s, { kind: 'sale', description: 'Bumbas noma', amountCents: 500 }, key()))
      .result;
    expect(
      await code(
        prepare(s, { source: { qr: g.qr }, target: { saleId }, amountCents: 500, owner: { personMatches: true } }),
      ),
    ).toBe('OWNER_CHECK_REQUIRED');
    const { code: c } = await ownerCodeForAccount(g.session, g.cardId);
    const p = await prepare(s, { source: { qr: g.qr }, target: { saleId }, amountCents: 500, owner: { code: c } });
    expect((await redeem(s, p.confirmationId, key())).result).toMatchObject({ after: 4500, stillDueCents: 0 });
  });
  it('reversing gives credit back once and reopens the booking', async () => {
    const g = await gift(5000);
    const ref = await booking(g.session);
    const r = await pay(await staff(), g.qr, ref, 2200);
    const mgr = await staff('manager');
    expect((await reverseOperation(mgr, r.result.operationId, { reason: 'Kļūda' }, key())).result).toMatchObject({
      restored: 2200,
      after: 5000,
    });
    expect(await code(reverseOperation(mgr, r.result.operationId, { reason: 'Kļūda' }, key()))).toBe(
      'ALREADY_REVERSED',
    );
    expect((await bookingRow(ref))!.paidCents).toBe(0);
  });
  it('the database itself refuses an overdraft', async () => {
    const g = await gift(1000);
    await expect(
      pool().query('update cards.gift_accounts set balance_cents = -1 where card_id = $1', [g.cardId]),
    ).rejects.toThrow(/check/);
  });
});

describe('buying', () => {
  it('sells one gift, sends one receipt and one gift email, and hides the code from the buyer', async () => {
    const o = await order();
    expect((await orderForBuyer(o.orderId, o.buyer, null)).state).toBe('pending');
    await send(o.session, 'paid');
    const seen = await orderForBuyer(o.orderId, o.buyer, null);
    expect(seen).toMatchObject({ state: 'paid', delivery: 'sent', simulated: true });
    expect(JSON.stringify(seen)).not.toMatch(/PBCARD|friend@/);
    const [receipt] = await mailsTo('buyer@customer.test');
    expect(receipt!.body).not.toMatch(/claim|PBCARD/);
    const [mail] = await mailsTo('friend@customer.test');
    expect(mail!.html).toContain('&#60;b&#62;Spēlē');
    expect(await code(orderForBuyer(o.orderId, randomToken(), null))).toBe('NOT_FOUND');
    expect(await reconcile()).toEqual([]);
  });
  it('14: forged, unpaid, wrong-amount, wrong-currency and redirect-only orders issue nothing', async () => {
    const o = await order();
    const e = await simulate(o.session, 'paid');
    expect(() => payments().readEvent(e.body, 't=1,v1=00')).toThrow();
    expect(() => payments().readEvent(e.body.replace('paid', 'paid '), e.signature.replace(/.$/, 'x'))).toThrow();
    // Paid at the provider and the buyer is back on our page, but no event yet.
    expect((await orderForBuyer(o.orderId, o.buyer, null)).state).toBe('pending');

    const unpaid = await order();
    const s = signSimulated({
      id: 'evt_unpaid',
      type: 'checkout.session.completed',
      livemode: false,
      data: {
        object: { id: unpaid.session, client_reference_id: unpaid.orderId, metadata: { kind: 'proballer_gift' } },
      },
    });
    await acceptPaymentEvent(payments().readEvent(s.body, s.signature));
    await runJobs();
    expect((await row(unpaid.orderId)).payment_state).toBe('pending');

    for (const change of ["currency = 'usd'", 'amount_cents = 100']) {
      const bad = await order();
      await pool().query(`update fixture.checkouts set ${change} where id = $1`, [bad.session]);
      await send(bad.session, 'paid');
      expect((await row(bad.orderId)).payment_state).toBe('review');
    }
    expect(await count('cards.cards')).toBe(0);
  });
  it('14: events from another mode, account or product are ignored', async () => {
    const o = await order();
    const base = {
      id: 'e1',
      type: 'checkout.session.completed',
      live: false,
      account: null,
      about: 'checkout',
      sessionRef: o.session,
      orderRef: o.orderId,
    } as const;
    expect(await acceptPaymentEvent({ ...base, live: true })).toBe('ignored');
    expect(await acceptPaymentEvent({ ...base, account: 'acct_other' })).toBe('ignored');
    expect(await acceptPaymentEvent({ ...base, orderRef: null })).toBe('ignored');
    expect(await count('cards.event_inbox')).toBe(0);
  });
  it('15: duplicate, parallel and different events for one payment issue one gift and one delivery', async () => {
    const o = await order();
    expect(await send(o.session, 'paid', 3)).toEqual(['stored', 'duplicate', 'duplicate']);
    const ids = await Promise.all(
      [1, 2, 3].map(async () => {
        const e = await simulate(o.session, 'paid');
        const ev = payments().readEvent(e.body, e.signature);
        await acceptPaymentEvent(ev);
        return ev.id;
      }),
    );
    await Promise.all(ids.map((id) => processPaymentEvent(id)));
    await runJobs();
    expect([await count('cards.cards'), await count('cards.deliveries')]).toEqual([1, 2]);
    expect(await mailsTo('friend@customer.test')).toHaveLength(1);
  });
  it('15: a late success after expiry still issues; an expiry after success changes nothing', async () => {
    const o = await order();
    await send(o.session, 'expired');
    expect((await row(o.orderId)).payment_state).toBe('expired');
    await send(o.session, 'paid');
    expect((await row(o.orderId)).payment_state).toBe('paid');
    const stale = signSimulated({
      id: 'evt_old',
      type: 'checkout.session.expired',
      livemode: false,
      data: { object: { id: o.session, client_reference_id: o.orderId, metadata: { kind: 'proballer_gift' } } },
    });
    await acceptPaymentEvent(payments().readEvent(stale.body, stale.signature));
    await runJobs();
    expect((await row(o.orderId)).payment_state).toBe('paid');
    expect(await count('cards.cards')).toBe(1);
  });
  it('15: a second real payment for one order is flagged and issues nothing', async () => {
    const o = await order();
    await send(o.session, 'paid');
    await pool().query(
      `insert into fixture.checkouts select 'sim_second', order_ref, amount_cents, currency, success_url, cancel_url, 'open' from fixture.checkouts where id = $1`,
      [o.session],
    );
    await pool().query(
      `insert into cards.checkout_sessions (session_ref, order_id, url) values ('sim_second', $1, 'x')`,
      [o.orderId],
    );
    await send('sim_second', 'paid');
    expect(await count('cards.cards')).toBe(1);
    expect((await reconcile()).map((f) => f.check)).toEqual(['payment needs review']);
  });
  it('17: a refund seen before the success event never becomes a gift', async () => {
    const o = await order();
    const paid = await simulate(o.session, 'paid');
    await send(o.session, 'refund');
    await acceptPaymentEvent(payments().readEvent(paid.body, paid.signature));
    await runJobs();
    expect(await row(o.orderId)).toMatchObject({ payment_state: 'refunded', card_id: null });
    expect(await mailsTo('friend@customer.test')).toEqual([]);
  });
  it('17: refund or dispute before a scheduled delivery stops it', async () => {
    const later = { when: 'later', date: '2027-06-01', time: '10:00' } as const;
    const due = () =>
      pool()
        .query(`update cards.deliveries set scheduled_at = now() - interval '1 minute' where kind = 'gift'`)
        .then(() =>
          pool().query(`update cards.outbox set run_at = now() - interval '1 minute' where kind = 'delivery'`),
        );
    const a = await order({ delivery: later });
    await send(a.session, 'paid');
    await send(a.session, 'refund', 2);
    const b = await order({ delivery: later, recipientEmail: 'second@customer.test' });
    await send(b.session, 'paid');
    await send(b.session, 'dispute');
    await due();
    await runJobs();
    const [ra, rb] = [await row(a.orderId), await row(b.orderId)];
    expect([ra.payment_state, rb.payment_state]).toEqual(['refunded', 'review']);
    expect(await card(ra.card_id!)).toMatchObject({ status: 'void', left: 0 });
    expect(await card(rb.card_id!)).toMatchObject({ status: 'frozen', left: 5000 });
    expect([...(await mailsTo('friend@customer.test')), ...(await mailsTo('second@customer.test'))]).toEqual([]);
    expect((await ops(ra.card_id!)).map((o) => o.delta)).toEqual([5000, -5000]);
    // A manager with the refund grant clears the dispute, and only then does the gift go out.
    const hold = (await card(rb.card_id!)).holds[0]!;
    const resume = { action: 'resume', holdId: hold.id, reason: 'Strīds atrisināts' } as const;
    expect(await code(cardAction(await staff('manager'), rb.card_id!, resume, key()))).toBe('FORBIDDEN');
    await cardAction(await staff('manager', ['cards.refund']), rb.card_id!, resume, key());
    await runJobs();
    expect(await mailsTo('second@customer.test')).toHaveLength(1);
    // The same dispute reported again must not freeze it a second time.
    await send(b.session, 'dispute');
    expect((await card(rb.card_id!)).holds).toEqual([]);
  });
  it('17: a refund of a gift already used, or a partial one, freezes the rest for review', async () => {
    const who = await customer('Friend', 'friend@customer.test');
    const o = await order();
    await send(o.session, 'paid');
    const { cardId } = await claimGift(who, await claimTokenFor('friend@customer.test'));
    const { qrOf } = await import('../support/kit');
    await pay(await staff(), await qrOf(cardId), await booking(who), 2200);
    await send(o.session, 'refund');
    expect(await card(cardId)).toMatchObject({ status: 'frozen', left: 2800 });
    const p = await order({ recipientEmail: 'p@customer.test' });
    await send(p.session, 'paid');
    await send(p.session, 'partial_refund');
    expect((await card((await row(p.orderId)).card_id!)).status).toBe('frozen');
  });
  it('checks amount, terms and the switch on the server, and keeps one order per key', async () => {
    for (const amountCents of [999, 50_100, 1050])
      expect(await code(startCheckout(input({ amountCents }), 'b', key(), 'ip'))).toBe('BAD_REQUEST');
    expect(await code(startCheckout(input({ termsVersion: 'old' }), 'b', key(), 'ip'))).toBe('BAD_REQUEST');
    const o = await order();
    const again = await startCheckout(input(), o.buyer, o.key, 'ip');
    expect(again).toEqual({ orderId: o.orderId, url: o.url });
    expect(await code(startCheckout(input({ amountCents: 2500 }), o.buyer, o.key, 'ip'))).toBe('IDEMPOTENCY_MISMATCH');
    overrideEnv({ FEATURE_GIFT_SALES: false });
    try {
      expect(await code(startCheckout(input(), 'b', key(), 'ip'))).toBe('FEATURE_DISABLED');
      // Sales are off, but what was already ordered still completes.
      await send(o.session, 'paid');
      expect((await row(o.orderId)).payment_state).toBe('paid');
    } finally {
      overrideEnv({ FEATURE_GIFT_SALES: true });
    }
  });
  it('rejects line breaks where they could reach a mail header', () => {
    expect(() => input({ recipientName: 'A\r\nBcc: x@y.test' })).toThrow();
    expect(() => input({ recipientEmail: 'a@b.test\nBcc: x@y.test' })).toThrow();
  });
});

describe('delivery', () => {
  it('16: a scheduled gift goes out at its time and not before', async () => {
    const o = await order({ delivery: { when: 'later', date: '2027-03-28', time: '04:00' } });
    await send(o.session, 'paid');
    const d = await one<{ scheduled_at: Date; state: string }>(
      pool(),
      `select * from cards.deliveries where kind = 'gift'`,
    );
    expect([d.scheduled_at.toISOString(), d.state]).toEqual(['2027-03-28T01:00:00.000Z', 'scheduled']);
    expect(await mailsTo('friend@customer.test')).toEqual([]);
    expect((await mailsTo('buyer@customer.test'))[0]!.body).toContain('04:00');
    await pool().query(`update cards.deliveries set scheduled_at = now(); `);
    await pool().query('update cards.outbox set run_at = now()');
    await runJobs();
    expect(await mailsTo('friend@customer.test')).toHaveLength(1);
  });
  it('19: a mail outage leaves the gift intact, retries the same link, and staff can requeue after it gave up', async () => {
    const sent: string[] = [];
    let down = true;
    setMailer({
      async send(m) {
        if (down) throw new Error('smtp down');
        sent.push(`${m.to} ${/claim#([\w-]+)/.exec(m.text)?.[1] ?? ''} ${m.key}`);
      },
    });
    const mgr = await staff('manager');
    const { issueCard } = await import('@/server/cards/issue');
    const r = await issueCard(
      mgr,
      {
        kind: 'gift',
        amountCents: 2500,
        design: 'night',
        recipientName: 'A',
        recipientEmail: 'a@customer.test',
        basis: { type: 'complimentary', reason: 'Tests' },
        locale: 'en',
      },
      key(),
    );
    for (let i = 0; i < 10; i++) {
      await runJobs();
      await pool().query('update cards.outbox set run_at = now() where done_at is null');
    }
    expect(await one(pool(), 'select state, attempts from cards.deliveries')).toEqual({
      state: 'failed',
      attempts: 10,
    });
    expect((await card(r.result.cardId)).left).toBe(2500);
    const digestBefore = await one<{ d: string }>(
      pool(),
      `select encode(token_digest,'hex') as d from cards.gift_claims`,
    );
    down = false;
    expect(await retryFailed(r.result.cardId)).toBe(1);
    await runJobs();
    expect(sent).toHaveLength(1);
    expect(await one(pool(), `select encode(token_digest,'hex') as d from cards.gift_claims`)).toEqual(digestBefore);
    expect(await count('cards.cards')).toBe(1);
  });
});

describe('claiming', () => {
  async function sent(email = 'friend@customer.test') {
    const o = await order({ recipientEmail: email });
    await send(o.session, 'paid');
    return { token: await claimTokenFor(email), cardId: (await row(o.orderId)).card_id! };
  }
  it('13: looking at the link does nothing, only the right account can accept, and it works once', async () => {
    const { token, cardId } = await sent();
    for (let i = 0; i < 3; i++)
      expect(await viewClaim(token, 'ip')).toMatchObject({
        state: 'open',
        senderName: 'Ģirts',
        recipientEmail: 'f•••@customer.test',
      });
    expect((await card(cardId)).status).toBe('unclaimed');
    expect(await code(claimGift(await customer(), token))).toBe('WRONG_ACCOUNT');
    const right = await customer('Žanete', 'friend@customer.test');
    const out = await Promise.all([1, 2, 3, 4].map(() => claimGift(right, token)));
    expect(new Set(out.map((x) => x.cardId))).toEqual(new Set([cardId]));
    expect(await count('cards.credentials')).toBe(1);
    expect(await viewClaim(token, 'ip')).toEqual({ state: 'claimed' });
    expect(await code(claimGift(await customer(), token))).toBe('ALREADY_CLAIMED');
  });
  it('13: resending makes the earlier link useless and creates no second gift', async () => {
    const { token, cardId } = await sent();
    const mgr = await staff('manager');
    await cardAction(mgr, cardId, { action: 'resend', newEmail: 'right@customer.test' }, key());
    await runJobs();
    const fresh = await claimTokenFor('right@customer.test');
    expect(fresh).not.toBe(token);
    const who = await customer('R', 'right@customer.test');
    expect(await code(claimGift(who, token))).toBe('NOT_FOUND');
    expect((await claimGift(who, fresh)).cardId).toBe(cardId);
    expect(await count('cards.cards')).toBe(1);
  });
  it('13: an expired link keeps the value and can only mail a new one to the recipient', async () => {
    const { token, cardId } = await sent();
    await pool().query(`update cards.gift_claims set token_expires_at = now() - interval '1 second'`);
    const who = await customer('F', 'friend@customer.test');
    expect(await viewClaim(token, 'ip')).toEqual({ state: 'expired' });
    expect(await code(claimGift(who, token))).toBe('LINK_EXPIRED');
    await renewClaimLink(token, 'ip');
    await runJobs();
    expect(await mailsTo('friend@customer.test')).toHaveLength(2);
    await claimGift(who, await claimTokenFor('friend@customer.test'));
    expect(await left(cardId)).toBe(5000);
  });
  it('an unclaimed gift has no scannable code', async () => {
    const { cardId } = await sent();
    expect((await card(cardId)).credential).toBeNull();
  });
});

describe('batch, totals and export', () => {
  const rows = [1, 2, 3].map((i) => ({ name: `Partneris ${i}`, email: `p${i}@customer.test`, amountCents: 2500 }));
  const batch = (o = {}) =>
    batchInput.parse({
      reason: 'Partneri 2027',
      senderName: 'ProBaller',
      design: 'court',
      locale: 'lv',
      confirmedTotalCents: 7500,
      rows,
      ...o,
    });
  it('24: a repeated batch issues nothing twice and finishes failed rows', async () => {
    const mgr = await staff('manager', ['cards.batch']);
    expect(await code(issueBatch(await staff('manager'), batch(), key()))).toBe('FORBIDDEN');
    expect(await code(issueBatch(mgr, batch({ confirmedTotalCents: 7000 }), key()))).toBe('BAD_REQUEST');
    expect(await code(issueBatch(mgr, batch({ rows: [rows[0], rows[0]], confirmedTotalCents: 5000 }), key()))).toBe(
      'BAD_REQUEST',
    );
    const k = key();
    // Make row 2 fail for a real reason inside its own transaction.
    await pool()
      .query(`create function cards.t_fail() returns trigger language plpgsql as $$ begin if new.recipient_email = 'p2@customer.test' then raise exception 'boom'; end if; return new; end $$;
      create trigger t_fail before insert on cards.gift_claims for each row execute function cards.t_fail()`);
    const first = await issueBatch(mgr, batch(), k);
    await pool().query('drop trigger t_fail on cards.gift_claims; drop function cards.t_fail()');
    expect(first).toMatchObject({ issued: 2, failed: 1, issuedCents: 5000 });
    const [a, b] = await Promise.all([issueBatch(mgr, batch(), k), issueBatch(mgr, batch(), k)]);
    for (const r of [a, b]) expect(r).toMatchObject({ failed: 0 });
    expect(await issueBatch(mgr, batch(), k)).toMatchObject({ issued: 3, failed: 0, issuedCents: 7500 });
    expect(await count('cards.cards')).toBe(3);
    expect(await code(issueBatch(mgr, batch({ reason: 'Cits' }), k))).toBe('IDEMPOTENCY_MISMATCH');
    expect(JSON.stringify(a)).not.toMatch(/PBCARD|claim|@/);
  });
  it('totals separate paid from promotional, and frozen from disputed', async () => {
    const mgr = await staff('manager', ['cards.batch', 'cards.export']);
    await issueBatch(mgr, batch(), key());
    const o = await order();
    await send(o.session, 'paid');
    const g = await gift(5000);
    await pay(await staff(), g.qr, await booking(g.session), 2200);
    await cardAction(mgr, g.cardId, { action: 'suspend', reason: 'x' }, key());
    const d = await order({ recipientEmail: 'z@customer.test' });
    await send(d.session, 'paid');
    await send(d.session, 'dispute');
    const r = await reports(mgr);
    expect(r.paid).toMatchObject({
      issued: 15000,
      redeemed: 2200,
      outstanding: 12800,
      unclaimed: 10000,
      suspended: 2800,
      disputed: 5000,
    });
    expect(r.promotional).toMatchObject({ issued: 7500, outstanding: 7500, unclaimed: 7500 });
    const csv = await exportOperations(mgr);
    expect(csv.split('\r\n')).toHaveLength(1 + 7);
    expect(csv).not.toMatch(/@|PBCARD/);
    expect((await many(pool(), `select 1 from cards.audit_log where action = 'export.operations'`)).length).toBe(1);
  });
  it('an adjustment cannot go below zero or above the original value', async () => {
    const g = await gift(5000);
    const mgr = await staff('manager', ['cards.adjust']);
    const adjust = (deltaCents: number) =>
      cardAction(mgr, g.cardId, { action: 'adjust', deltaCents, reason: 'Labojums' }, key());
    expect(await code(adjust(-5001))).toBe('INSUFFICIENT_BALANCE');
    expect(await code(adjust(1))).toBe('INSUFFICIENT_BALANCE');
    await adjust(-1000);
    expect(await left(g.cardId)).toBe(4000);
    expect(await reconcile()).toEqual([]);
  });
});
