import { expect, test } from '@playwright/test';
import { addCustomer } from '@/server/fixture/seed';
import { fixtureReservations } from '@/server/fixture/reservations';
import { periodFor } from '@/server/cards/issue';
import { localDate } from '@/lib/time';
import { transaction } from '@/server/db';
import { address, enterCode, mailTo, member, person, PHONE, signIn, staffIn } from './kit';
import { OFF_PORT } from './env';

test('a manager issues a card for an existing membership and the member opens it', async ({ browser }) => {
  const email = address('anna');
  await transaction(async (tx) => {
    const customerRef = await addCustomer(tx, 'Anna Šķēle', email);
    await fixtureReservations.createMembership(tx, {
      customerRef,
      productCode: 'pro',
      ...periodFor(localDate(new Date()), 90),
      purchaseRef: email,
    });
  });
  const desk = await person(browser);
  await staffIn(desk, 'manager', '/lv/admin/cards/issue');
  await desk.getByRole('searchbox').fill(email);
  await desk.getByRole('button', { name: /Anna Šķēle/ }).click();
  await desk.getByRole('button', { name: 'Pārbaudīt' }).click();
  await desk.getByRole('button', { name: 'Izsniegt' }).click();
  await expect(desk.getByText('Karte ir izsniegta')).toBeVisible();

  const phone = await person(browser, PHONE);
  const link = /https?:\S+\/cards\/\S+/.exec(await mailTo(email, /karte ir gatava/))![0];
  await phone.goto(link);
  await phone.waitForURL(/login\?next=/);
  await enterCode(phone, email);
  await phone.waitForURL(/\/lv\/cards\/[0-9a-f-]{36}$/);
  await expect(phone.locator('.pass .big')).toHaveText('20/ 20');
  const apple = phone.getByRole('link', { name: 'Pievienot Apple Wallet' });
  const pass = await phone.request.get((await apple.getAttribute('href'))!);
  expect(pass.headers()['content-type']).toBe('application/vnd.apple.pkpass');
  expect((await pass.body()).subarray(0, 2).toString()).toBe('PK');
  // Test signatures are called what they are.
  await expect(phone.getByText(/testa paraksts/i)).toBeVisible();
});

test('an owner suspends a lost card, and a manager replaces and restores it', async ({ browser }) => {
  const m = await member('Laura Ozola');
  const phone = await person(browser, PHONE);
  await signIn(phone, m.email);
  await phone.goto(`/lv/cards/${m.cardId}`);
  await phone.getByRole('button', { name: 'Apturēt karti' }).click();
  await phone.getByRole('button', { name: 'Jā, apturēt' }).click();
  await expect(phone.getByRole('button', { name: /Rādīt QR/ })).toHaveCount(0);

  const desk = await person(browser);
  await staffIn(desk, 'manager', `/lv/admin/cards/${m.cardId}`);
  await expect(desk.getByText('Apturēta').first()).toBeVisible();
  const act = async (name: RegExp) => {
    const box = desk.locator('details', { has: desk.locator('summary', { hasText: name }) });
    await box.locator('summary').click();
    await box.getByLabel('Iemesls').fill('Atrasts telefons');
    await box.getByRole('button', { name: 'Apstiprināt' }).click();
  };
  await act(/Aizstāt QR/);
  await expect(desk.getByText('Saglabāts.')).toBeVisible();
  await act(/^Noņemt apturēšanu|^Atjaunot/);
  await expect(desk.locator('.status.active').first()).toBeVisible();
  await phone.reload();
  await expect(phone.getByRole('button', { name: /Rādīt QR/ })).toBeVisible();
});

test('people only see what is theirs', async ({ browser, request }) => {
  const [a, b] = [await member(), await member('Cits Cilvēks')];
  const page = await person(browser, PHONE);
  await page.goto(`/lv/cards/${a.cardId}`);
  await expect(page).toHaveURL(/login/);
  await signIn(page, a.email);
  expect((await page.goto(`/lv/cards/${b.cardId}`))!.status()).toBe(404);
  for (const path of ['', '/qr', '/apple.pkpass'])
    expect((await page.request.get(`/api/me/cards/${b.cardId}${path}`)).status()).toBe(404);
  // A customer is not staff.
  await page.goto('/lv/admin/cards');
  await expect(page).toHaveURL(/admin\/login/);
  expect((await page.request.get('/api/admin/cards')).status()).toBe(401);

  const desk = await person(browser);
  await staffIn(desk, 'reception', '/lv/admin/reports');
  await expect(desk.getByText('Jums nav piekļuves šai sadaļai.')).toBeVisible();
  await expect(desk.getByRole('link', { name: 'Izsniegt' })).toHaveCount(0);
  expect((await desk.request.get('/api/admin/reports')).status()).toBe(403);
  // Another site cannot act with the cookies of a signed-in person.
  const forged = await desk.request.post(`/api/admin/cards/inspect`, {
    data: { cardId: a.cardId },
    headers: { origin: 'https://evil.example' },
  });
  expect(forged.status()).toBe(403);

  const r = await request.get('/lv/login');
  expect(r.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(r.headers()['referrer-policy']).toBe('no-referrer');
});

test('with every switch off there are no pages and no API', async ({ request }) => {
  const at = `http://localhost:${OFF_PORT}`;
  for (const p of ['/lv/cards', '/lv/gifts', '/lv/gifts/claim', '/lv/admin/scan', '/lv/login'])
    expect((await request.get(at + p)).status(), p).toBe(404);
  for (const p of ['/api/me/cards', '/api/admin/cards', '/api/wallet/apple/v1/passes/x/y']) {
    const r = await request.get(at + p);
    expect(r.status(), p).toBeGreaterThanOrEqual(401);
    expect(await r.text(), p).not.toContain('balance');
  }
});
