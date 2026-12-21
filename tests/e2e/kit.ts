import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { localDate } from '@/lib/time';
import { cardForMembership, periodFor } from '@/server/cards/issue';
import { one, maybe, pool, transaction } from '@/server/db';
import { fixtureReservations } from '@/server/fixture/reservations';
import { addBooking, addCustomer } from '@/server/fixture/seed';
import { BASE } from './env';

export const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1',
};
export const address = (name: string) => `${name}-${randomUUID().slice(0, 8)}@example.test`;

/** A separate person: own cookies, and an own address for rate limits. */
export async function person(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const ip = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`;
  const ctx = await browser.newContext({
    baseURL: BASE,
    locale: 'lv-LV',
    timezoneId: 'Europe/London',
    ...options,
    extraHTTPHeaders: { 'x-real-ip': ip },
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  return page;
}
export async function mailTo(email: string, subject: RegExp): Promise<string> {
  let body: string | undefined;
  await expect
    .poll(
      async () => {
        const m = await maybe<{ body: string }>(
          pool(),
          'select body from fixture.mail_sink where to_email = $1 and subject ~ $2 order by sent_at desc limit 1',
          [email, subject.source],
        );
        return (body = m?.body);
      },
      { timeout: 15_000 },
    )
    .toBeTruthy();
  return body!;
}
const LOGIN = /pieteikšanās|sign-in/;
/** Signs in on whatever page currently shows the form. */
export async function enterCode(page: Page, email: string) {
  const before = await one<{ n: number }>(
    pool(),
    'select count(*)::int as n from fixture.mail_sink where to_email = $1 and subject ~ $2',
    [email, LOGIN.source],
  );
  await page.getByLabel(/^(E-pasts|Email)$/).fill(email);
  await page.getByRole('button', { name: /Nosūtīt kodu|Send code/ }).click();
  await expect(page.getByLabel(/6 ciparu kods|6-digit code/)).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await one<{ n: number }>(
            pool(),
            'select count(*)::int as n from fixture.mail_sink where to_email = $1 and subject ~ $2',
            [email, LOGIN.source],
          )
        ).n,
    )
    .toBeGreaterThan(before.n);
  const code = /\b\d{6}\b/.exec(await mailTo(email, LOGIN))![0];
  await page.getByLabel(/6 ciparu kods|6-digit code/).fill(code);
  await page.getByRole('button', { name: /^(Pieteikties|Sign in)$/ }).click();
  await expect(page.getByLabel(/6 ciparu kods|6-digit code/)).toBeHidden();
}
export async function signIn(page: Page, email: string, l = 'lv') {
  await page.goto(`/${l}/login`);
  await enterCode(page, email);
  await page.waitForURL(/\/cards/);
}
/** Staff sessions are created once per role and worker: the sign-in limit per address is strict on purpose. */
export async function staffIn(page: Page, role: 'reception' | 'manager', path = '/lv/admin/scan') {
  const email = address(role);
  await pool().query(
    `insert into cards.staff (email, name, role, extra_permissions, venue_ids) values ($1, $2, $3, $4, '{proballer-arena}')`,
    [
      email,
      role === 'manager' ? 'Vadītāja Paraugs' : 'Reģistratūra Paraugs',
      role,
      role === 'manager' ? '{cards.adjust,cards.batch,cards.refund,cards.export}' : '{}',
    ],
  );
  await page.goto('/lv/admin/login');
  await enterCode(page, email);
  await page.waitForURL(/admin\/scan/);
  if (path !== '/lv/admin/scan') await page.goto(path);
}

export interface Member {
  email: string;
  name: string;
  customerRef: string;
  cardId: string;
  bookingRef: string;
}
/** A member with a card and one booking today. Bookings are at noon so the date is right in any zone. */
export async function member(
  name = 'Anna Bērziņa',
  product = 'base-m',
  booking: { minutes?: number; court?: 'M' | 'XL' } = {},
): Promise<Member> {
  return transaction(async (tx) => {
    const email = address('member');
    const customerRef = await addCustomer(tx, name, email);
    const m = await fixtureReservations.createMembership(tx, {
      customerRef,
      productCode: product,
      ...periodFor(localDate(new Date()), 60),
      purchaseRef: randomUUID(),
    });
    const cardId = await cardForMembership(tx, { kind: 'system', id: 'e2e' }, m, { origin: 'linked', locale: 'lv' });
    const bookingRef = `B-${randomUUID().slice(0, 8)}`;
    await addBooking(tx, 'proballer-arena', { ref: bookingRef, customerRef, hour: 12, ...booking });
    return { email, name, customerRef, cardId, bookingRef };
  });
}
/** Opens the owner's card page, shows the QR code and returns it as an image. */
export async function qrImage(page: Page, cardId: string, l = 'lv'): Promise<Buffer> {
  await page.goto(`/${l}/cards/${cardId}`);
  await page.getByRole('button', { name: /Rādīt QR|Show QR/ }).click();
  await expect(page.getByRole('img', { name: 'QR' })).toBeVisible();
  return page.getByRole('img', { name: 'QR' }).screenshot();
}
/** A browser whose camera is a video of the given picture, slightly off centre as in a real hand. */
export async function browserWithCamera(png: Buffer): Promise<Browser> {
  const dir = mkdtempSync(join(tmpdir(), 'cards-cam-'));
  writeFileSync(join(dir, 'qr.png'), png);
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-loop',
    '1',
    '-i',
    join(dir, 'qr.png'),
    '-t',
    '1',
    '-r',
    '10',
    '-vf',
    'scale=420:420,rotate=0.06:c=gray,pad=1280:720:470:130:gray',
    '-pix_fmt',
    'yuvj420p',
    '-q:v',
    '3',
    join(dir, 'cam.mjpeg'),
  ]);
  return chromium.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${join(dir, 'cam.mjpeg')}`,
    ],
  });
}
export const visitsLeft = async (m: Member) =>
  transaction(async (tx) => (await fixtureReservations.membershipsOf(tx, m.customerRef))[0]!.current.visitsLeft);
