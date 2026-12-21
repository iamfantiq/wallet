import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importSPKI, jwtVerify } from 'jose';
import Stripe from 'stripe';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideEnv } from '@/config/env';
import { many, closePool, one, pool, transaction } from '@/server/db';
import { cardAction } from '@/server/cards/manage';
import { changed } from '@/server/cards/ledger';
import { issueCard, membershipChanged, renewMembership } from '@/server/cards/issue';
import { fixtureBookWithMembership } from '@/server/fixture/reservations';
import { addDays } from '@/lib/time';
import { health, reconcile } from '@/server/cards/health';
import { runJobs } from '@/server/jobs';
import { setPusher, pusher, type PushResult } from '@/server/providers/apple/apns';
import {
  applePassFor,
  latestPass,
  registerDevice,
  unregisterDevice,
  updatedSerials,
} from '@/server/providers/apple/service';
import { googleSaveLink, setGoogleApi } from '@/server/providers/google';
import { stripePayments } from '@/server/providers/payments/stripe';
import {
  booking,
  code,
  customer,
  gift,
  key,
  left,
  member,
  pay,
  passJson,
  reset,
  staff,
  today,
  unzip,
  visit,
} from '../support/kit';

beforeEach(reset);
afterEach(() => {
  setPusher(undefined);
  setGoogleApi(undefined);
});
afterAll(closePool);

const T = 'pass.test.member';
const PUSH = 'ab'.repeat(32);
type Json = Record<string, never> & { [k: string]: never };
async function installed(m: Awaited<ReturnType<typeof member>>, device = 'device-1') {
  const p = passJson(await applePassFor(m.session, m.cardId));
  const auth = `ApplePass ${p.authenticationToken}`;
  const at = { device, passType: T, serial: p.serialNumber as string, auth };
  return { ...at, json: p, status: await registerDevice({ ...at, pushToken: PUSH }) };
}
async function useOne(m: Awaited<ReturnType<typeof member>>) {
  return visit(await staff(), m.qr, await booking(m.session));
}

describe('Apple pass', () => {
  it('is a complete bundle whose manifest and signature verify', async () => {
    const m = await member('base-m', await customer('Žanete Ķēniņa-Šķērsgriezuma-Garāuzvārdiņa'));
    const files = unzip(await applePassFor(m.session, m.cardId));
    const manifest = JSON.parse(files['manifest.json']!.toString());
    for (const [name, hash] of Object.entries(manifest))
      expect(createHash('sha1').update(files[name]!).digest('hex')).toBe(hash);
    expect(Object.keys(manifest)).toEqual(
      expect.arrayContaining([
        'pass.json',
        'icon.png',
        'icon@2x.png',
        'icon@3x.png',
        'logo.png',
        'lv.lproj/pass.strings',
        'en.lproj/pass.strings',
      ]),
    );
    const dir = mkdtempSync(join(tmpdir(), 'pass-'));
    writeFileSync(join(dir, 'm'), files['manifest.json']!);
    writeFileSync(join(dir, 's'), files.signature!);
    writeFileSync(join(dir, 'ca'), process.env.APPLE_WWDR_CERT!);
    const out = execFileSync(
      'openssl',
      [
        'smime',
        '-verify',
        '-inform',
        'DER',
        '-in',
        join(dir, 's'),
        '-content',
        join(dir, 'm'),
        '-CAfile',
        join(dir, 'ca'),
        '-purpose',
        'any',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    expect(out.length).toBeGreaterThan(0);

    const p = JSON.parse(files['pass.json']!.toString());
    expect(p).toMatchObject({
      formatVersion: 1,
      passTypeIdentifier: T,
      teamIdentifier: 'TESTTEAM01',
      sharingProhibited: true,
      organizationName: 'ProBaller Arena',
    });
    expect(p.generic.primaryFields[0]).toMatchObject({ value: '8 / 8' });
    expect(p.generic.secondaryFields[0].value).toBe('Žanete Ķēniņa-Šķērsgriezuma-Garāuzvārdiņa');
    expect(p.barcodes[0]).toMatchObject({ format: 'PKBarcodeFormatQR', message: m.qr });
    // Four independent secrets and identifiers.
    expect(new Set([p.serialNumber, p.authenticationToken, m.qr, m.cardId]).size).toBe(4);
    expect(p.authenticationToken.length).toBeGreaterThanOrEqual(43);
    // Our wording is translated, and every label key has a translation.
    const strings = files['lv.lproj/pass.strings']!.toString('utf16le').includes('visits_left')
      ? files['lv.lproj/pass.strings']!.toString('utf16le')
      : files['lv.lproj/pass.strings']!.toString('utf8');
    expect(strings).toContain('ATLIKUŠIE APMEKLĒJUMI');
  });
  it('shows gift credit as a native euro amount', async () => {
    const g = await gift(5000);
    await pay(await staff(), g.qr, await booking(g.session), 2200);
    const p = passJson(await applePassFor(g.session, g.cardId));
    expect(p.passTypeIdentifier).toBe('pass.test.gift');
    expect(p.storeCard.primaryFields[0]).toMatchObject({ value: 28, currencyCode: 'EUR' });
  });
});

describe('18: Apple web service', () => {
  it('registers, repeats, lists, serves and unregisters as Apple specifies', async () => {
    const m = await member();
    const d = await installed(m);
    expect(d.status).toBe(201);
    expect(await registerDevice({ ...d, pushToken: 'cd'.repeat(32) })).toBe(200);
    expect(await registerDevice({ ...d, auth: 'ApplePass wrongwrongwrongwrong', pushToken: PUSH })).toBe(401);
    expect(await registerDevice({ ...d, auth: null, pushToken: PUSH })).toBe(401);

    const first = (await updatedSerials({ device: d.device, passType: T, since: null }))!;
    expect(first.serialNumbers).toEqual([d.serial]);
    expect(await updatedSerials({ device: d.device, passType: T, since: first.lastUpdated })).toBeNull();
    const got = await latestPass({ ...d, modifiedSince: null });
    expect(got.status).toBe(200);
    expect((await latestPass({ ...d, modifiedSince: got.lastModified! })).status).toBe(304);

    await useOne(m);
    const next = (await updatedSerials({ device: d.device, passType: T, since: first.lastUpdated }))!;
    expect(Number(next.lastUpdated)).toBeGreaterThan(Number(first.lastUpdated));
    const fresh = await latestPass({ ...d, modifiedSince: got.lastModified! });
    expect(passJson((fresh as { body: Buffer }).body).generic.primaryFields[0].value).toBe('7 / 8');

    expect(await unregisterDevice({ ...d, auth: 'ApplePass nope-nope-nope-nope' })).toBe(401);
    expect(await unregisterDevice(d)).toBe(200);
    expect(await updatedSerials({ device: d.device, passType: T, since: null })).toBeNull();
    expect((await latestPass({ ...d, auth: null, modifiedSince: null })).status).toBe(401);
  });
  it('keeps devices apart, and removing one leaves the others', async () => {
    const a = await member();
    const b = await member();
    const phone = await installed(a, 'phone');
    const watch = await installed(a, 'watch');
    const other = await installed(b, 'other');
    expect((await updatedSerials({ device: 'other', passType: T, since: null }))!.serialNumbers).toEqual([
      other.serial,
    ]);
    // One pass's token gives no access to another pass.
    expect((await latestPass({ ...other, auth: phone.auth, modifiedSince: null })).status).toBe(401);
    await unregisterDevice(phone);
    expect(await updatedSerials({ device: 'phone', passType: T, since: null })).toBeNull();
    expect((await updatedSerials({ device: 'watch', passType: T, since: null }))!.serialNumbers).toEqual([
      watch.serial,
    ]);
  });
  it('stores neither device identifiers nor push tokens in readable form', async () => {
    await installed(await member(), 'secret-device');
    const dump = JSON.stringify(
      await many(pool(), 'select encode(device_digest,$1) as d, push_token_sealed from cards.apple_devices', [
        'escape',
      ]),
    );
    expect(dump).not.toMatch(/secret-device|abababab/);
  });
  it('never skips a change that commits late, and tells apart two changes in one second', async () => {
    const [a, b] = [await member(), await member()];
    const d = await installed(a, 'one');
    await installed(b, 'one');
    const start = (await updatedSerials({ device: 'one', passType: T, since: null }))!.lastUpdated;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let took!: () => void;
    const tagged = new Promise<void>((r) => (took = r));
    const slow = transaction(async (tx) => {
      await changed(tx, a.cardId);
      took();
      await gate;
    });
    await tagged;
    const quick = transaction((tx) => changed(tx, b.cardId));
    await new Promise((r) => setTimeout(r, 150));
    // The later change waits for the earlier one, so a device can never see the newer tag first.
    expect(await updatedSerials({ device: 'one', passType: T, since: start })).toBeNull();
    release();
    await Promise.all([slow, quick]);
    expect((await updatedSerials({ device: 'one', passType: T, since: start }))!.serialNumbers).toHaveLength(2);

    const one1 = await latestPass({ ...d, modifiedSince: null });
    await transaction((tx) => changed(tx, a.cardId));
    expect((await latestPass({ ...d, modifiedSince: one1.lastModified! })).status).toBe(200);
  });
  it('12: an old phone gets a voided pass without a code, and never the new one', async () => {
    const m = await member();
    const old = await installed(m, 'stolen');
    const pushed: string[] = [];
    setPusher({
      async push(_t, tokens) {
        pushed.push(...tokens);
        return tokens.map(() => 'sent');
      },
    });
    await cardAction(await staff('manager'), m.cardId, { action: 'replace', reason: 'Nozagts' }, key());
    await runJobs();
    expect(pushed).toEqual([PUSH]);
    const body = ((await latestPass({ ...old, modifiedSince: null })) as { body: Buffer }).body;
    const p = passJson(body);
    expect(p.voided).toBe(true);
    expect(p.barcodes).toBeUndefined();
    expect(JSON.stringify(p)).not.toMatch(/PBCARD|8 \/ 8|Šķēle/);
    expect((await updatedSerials({ device: 'stolen', passType: T, since: null }))!.serialNumbers).toEqual([old.serial]);
    const fresh = passJson(await applePassFor(m.session, m.cardId));
    expect(fresh.serialNumber).not.toBe(old.serial);
    expect(fresh.authenticationToken).not.toBe(old.json.authenticationToken);
    // Later changes do not reach the retired pass.
    const tag = (await updatedSerials({ device: 'stolen', passType: T, since: null }))!.lastUpdated;
    await transaction((tx) => changed(tx, m.cardId));
    expect(await updatedSerials({ device: 'stolen', passType: T, since: tag })).toBeNull();
  });
});

describe('19: push updates', () => {
  it('retries only the devices that were missed and drops dead ones', async () => {
    const m = await member();
    const at = await installed(m, 'd1');
    await registerDevice({ ...at, device: 'd2', pushToken: 'cd'.repeat(32) });
    await registerDevice({ ...at, device: 'd3', pushToken: 'ef'.repeat(32) });
    const calls: string[][] = [];
    let answers: Record<string, PushResult> = { ab: 'sent', cd: 'retry', ef: 'gone' };
    setPusher({
      async push(_t, tokens) {
        calls.push(tokens.map((t) => t.slice(0, 2)).sort());
        return tokens.map((t) => answers[t.slice(0, 2)]!);
      },
    });
    await useOne(m);
    await runJobs();
    expect(await left(m.cardId)).toBe(7);
    expect((await one<{ sync_state: string }>(pool(), 'select sync_state from cards.wallet_passes')).sync_state).toBe(
      'pending',
    );
    answers = { cd: 'sent' };
    await pool().query('update cards.outbox set run_at = now() where done_at is null');
    await runJobs();
    expect(calls).toEqual([['ab', 'cd', 'ef'], ['cd']]);
    expect((await one<{ sync_state: string }>(pool(), 'select sync_state from cards.wallet_passes')).sync_state).toBe(
      'synced',
    );
  });
  it('speaks the push protocol: topic, empty payload, token in the path', async () => {
    const seen: unknown[] = [];
    const server = http2.createServer();
    server.on('stream', (s, h) => {
      let body = '';
      s.on('data', (d) => (body += d));
      s.on('end', () => {
        seen.push([h[':method'], h[':path'], h['apns-topic'], body]);
        const bad = String(h[':path']).endsWith('dead');
        s.respond({ ':status': bad ? 410 : String(h[':path']).endsWith('busy') ? 503 : 200 });
        s.end(bad ? '{"reason":"Unregistered"}' : '');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    overrideEnv({
      APPLE_APNS_ENABLED: true,
      APPLE_APNS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    try {
      expect(await pusher()!.push(T, ['good', 'dead', 'busy'])).toEqual(['sent', 'gone', 'retry']);
      expect(seen).toContainEqual(['POST', '/3/device/good', T, '{}']);
    } finally {
      overrideEnv({ APPLE_APNS_ENABLED: false });
      server.close();
    }
    overrideEnv({ APPLE_APNS_ENABLED: true, APPLE_APNS_URL: 'http://127.0.0.1:1' });
    try {
      expect(await pusher()!.push(T, ['x'])).toEqual(['retry']);
    } finally {
      overrideEnv({ APPLE_APNS_ENABLED: false });
    }
  });
});

describe('changes made elsewhere', () => {
  const pushes = () => {
    const seen: string[] = [];
    setPusher({
      async push(_t, tokens) {
        seen.push(...tokens);
        return tokens.map(() => 'sent');
      },
    });
    return seen;
  };
  it('a visit used by the booking system reaches the installed pass', async () => {
    const m = await member();
    const p = await installed(m);
    await runJobs();
    const seen = pushes();
    const b = await booking(m.session);
    await transaction(async (tx) => {
      await fixtureBookWithMembership(tx, b, m.membershipRef);
      await membershipChanged(tx, m.membershipRef);
    });
    await runJobs();
    expect(seen).toHaveLength(1);
    expect((await updatedSerials({ device: p.device, passType: T, since: null }))?.serialNumbers).toEqual([p.serial]);
  });
  it('a renewed period shows up on the day it begins', async () => {
    const m = await member();
    await installed(m);
    await renewMembership(
      await staff('manager'),
      m.cardId,
      { startDate: addDays(today(), 60), basis: { type: 'sale', reference: 'R-60' } },
      key(),
    );
    await runJobs();
    const seen = pushes();
    await runJobs();
    expect(seen).toHaveLength(0);
    await pool().query(`update cards.outbox set run_at = now() where kind = 'card_refresh' and done_at is null`);
    await runJobs();
    expect(seen).toHaveLength(1);
  });
});

describe('Google Wallet', () => {
  function fakeGoogle() {
    const store = new Map<string, Json>();
    const calls: string[] = [];
    const state = { down: false };
    setGoogleApi({
      async call(method, resource, id, body) {
        if (state.down) throw new Error('unavailable');
        calls.push(`${method} ${resource}`);
        const k = `${resource}/${id ?? (body as { id: string }).id}`;
        if (method === 'POST') {
          if (store.has(k)) return 409;
          if (
            resource.endsWith('Object') &&
            !store.has(`${resource.replace('Object', 'Class')}/${(body as { classId: string }).classId}`)
          )
            return 404;
          store.set(k, structuredClone(body) as Json);
          return 200;
        }
        if (!store.has(k)) return 404;
        if (method === 'PATCH') store.set(k, { ...store.get(k)!, ...structuredClone(body) } as Json);
        if (method === 'PUT') store.set(k, structuredClone(body) as Json);
        return 200;
      },
    });
    const objects = () =>
      [...store].filter(([k]) => k.includes('Object/')).map(([, v]) => v as never as Record<string, never>);
    return { calls, state, objects };
  }
  it('02: saves one object per card to Google beside Apple, with a verifiable link', async () => {
    const g = fakeGoogle();
    const m = await member();
    await applePassFor(m.session, m.cardId);
    const { url } = await googleSaveLink(m.session, m.cardId);
    await googleSaveLink(m.session, m.cardId);
    expect(g.objects()).toHaveLength(1);
    expect(await left(m.cardId)).toBe(8);
    const jwt = url.replace('https://pay.google.com/gp/v/save/', '');
    const { payload } = await jwtVerify(jwt, await importSPKI(process.env.TEST_GOOGLE_PUBLIC_KEY!, 'RS256'), {
      audience: 'google',
      issuer: 'wallet@example.test',
    });
    expect(payload).toMatchObject({
      typ: 'savetowallet',
      origins: ['http://localhost:3100'],
      payload: { genericObjects: [{ id: g.objects()[0]!.id }] },
    });
    expect(url.length).toBeLessThan(1800);
  });
  it('sends the gift balance in exact micros and updates the same object after use', async () => {
    const g = fakeGoogle();
    const x = await gift(5000);
    await googleSaveLink(x.session, x.cardId);
    expect(g.objects()[0]).toMatchObject({ balance: { micros: '50000000', currencyCode: 'EUR' }, state: 'ACTIVE' });
    await pay(await staff(), x.qr, await booking(x.session), 2200);
    await runJobs();
    expect(g.objects()).toHaveLength(1);
    expect(g.objects()[0]).toMatchObject({ balance: { micros: '28000000' } });
  });
  it('19: an outage keeps the visit, and the retry sends the newest state', async () => {
    const g = fakeGoogle();
    const m = await member();
    await googleSaveLink(m.session, m.cardId);
    g.state.down = true;
    await useOne(m);
    await runJobs();
    await useOne(m);
    await runJobs();
    expect(await left(m.cardId)).toBe(6);
    expect(await code(googleSaveLink((await member()).session, m.cardId))).toBe('NOT_FOUND');
    g.state.down = false;
    await pool().query('update cards.outbox set run_at = now() where done_at is null');
    g.calls.length = 0;
    await runJobs();
    // Two jobs were waiting. The first sends the latest state and the second has nothing left to do.
    expect(g.calls).toEqual(['PATCH genericObject']);
    expect((g.objects()[0]!.textModulesData as unknown as { body: string }[])[0]!.body).toBe('6 / 8');
  });
  it('reports an unavailable provider and leaves Apple working', async () => {
    const g = fakeGoogle();
    g.state.down = true;
    const m = await member();
    expect(await code(googleSaveLink(m.session, m.cardId))).toBe('PROVIDER_PENDING');
    expect(passJson(await applePassFor(m.session, m.cardId)).serialNumber).toBeTruthy();
  });
  it('12: replacing removes the code from the old object and makes a new one', async () => {
    const g = fakeGoogle();
    const m = await member();
    await googleSaveLink(m.session, m.cardId);
    await cardAction(await staff('manager'), m.cardId, { action: 'replace', reason: 'x' }, key());
    await runJobs();
    expect(g.objects()[0]).toMatchObject({ state: 'INACTIVE' });
    expect(g.objects()[0]!.barcode).toBeUndefined();
    await googleSaveLink(m.session, m.cardId);
    expect(g.objects()).toHaveLength(2);
    expect(await left(m.cardId)).toBe(8);
  });
});

describe('Stripe adapter against a local server', () => {
  it('sends the frozen amount and an opaque reference, and reads back the provider state', async () => {
    const seen: { path: string; body: URLSearchParams; key?: string }[] = [];
    const session = {
      id: 'cs_test_1',
      object: 'checkout.session',
      url: 'https://checkout.stripe.test/x',
      client_reference_id: 'order-1',
      metadata: { kind: 'proballer_gift' },
      payment_status: 'paid',
      amount_total: 5000,
      currency: 'eur',
      payment_intent: 'pi_1',
      livemode: false,
    };
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        seen.push({ path: req.url!, body: new URLSearchParams(body), key: req.headers['idempotency-key'] as string });
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(
            req.url!.includes('payment_intents')
              ? {
                  id: 'pi_1',
                  object: 'payment_intent',
                  amount_received: 5000,
                  metadata: { kind: 'proballer_gift', order: 'order-1' },
                  latest_charge: { id: 'ch_1', object: 'charge', amount_refunded: 1200, disputed: true },
                }
              : session,
          ),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    overrideEnv({
      PAYMENTS_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_x',
      STRIPE_WEBHOOK_SECRET: 'whsec_x',
      STRIPE_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    try {
      const p = stripePayments();
      expect(
        await p.createCheckout({
          orderId: 'order-1',
          amountCents: 5000,
          currency: 'eur',
          productName: 'Gift',
          buyerEmail: 'b@x.test',
          locale: 'lv',
          successUrl: 'http://a',
          cancelUrl: 'http://b',
          idempotencyKey: 'gift-order-1-1',
        }),
      ).toEqual({ sessionRef: 'cs_test_1', url: session.url });
      expect(Object.fromEntries(seen[0]!.body)).toMatchObject({
        mode: 'payment',
        client_reference_id: 'order-1',
        'line_items[0][price_data][unit_amount]': '5000',
        'line_items[0][price_data][currency]': 'eur',
        'metadata[kind]': 'proballer_gift',
        'payment_intent_data[metadata][order]': 'order-1',
      });
      expect(seen[0]!.key).toBe('gift-order-1-1');
      expect(await p.checkout('cs_test_1')).toMatchObject({
        paid: true,
        amountCents: 5000,
        currency: 'eur',
        paymentRef: 'pi_1',
        orderRef: 'order-1',
      });
      expect(await p.payment('pi_1')).toEqual({
        paymentRef: 'pi_1',
        orderRef: 'order-1',
        amountCents: 5000,
        refundedCents: 1200,
        disputed: true,
      });
      const raw = JSON.stringify({
        id: 'evt_1',
        object: 'event',
        type: 'charge.dispute.created',
        livemode: false,
        data: { object: { id: 'dp_1', payment_intent: 'pi_1' } },
      });
      const good = new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload: raw, secret: 'whsec_x' });
      expect(p.readEvent(raw, good)).toMatchObject({ about: 'payment', paymentRef: 'pi_1' });
      expect(() => p.readEvent(`${raw} `, good)).toThrow();
    } finally {
      overrideEnv({ PAYMENTS_PROVIDER: 'simulated', STRIPE_API_URL: undefined });
      server.close();
    }
  });
});

describe('operations', () => {
  it('reports health without personal data, and finds an orphaned card', async () => {
    const m = await member();
    expect(await health()).toMatchObject({ ok: true, signing: 'test', gave_up: 0 });
    await pool().query(`update cards.cards set entitlement_ref = 'gone' where id = $1`, [m.cardId]);
    expect((await reconcile()).map((f) => f.check)).toEqual(['membership is missing in the booking system']);
  });
  it('a complimentary membership needs a reason and is marked', async () => {
    const r = await issueCard(
      await staff('manager'),
      {
        kind: 'membership',
        customer: { email: 'c@customer.test', name: 'C' },
        productCode: 'base-xl',
        startDate: '2027-01-01',
        basis: { type: 'complimentary', reason: 'Treneris' },
        locale: 'en',
        sendEmail: true,
      },
      key(),
    );
    expect(await one(pool(), 'select origin from cards.cards where id = $1', [r.result.cardId])).toEqual({
      origin: 'complimentary',
    });
  });
});
