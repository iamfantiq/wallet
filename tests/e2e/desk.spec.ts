import { expect, test, type Page } from '@playwright/test';
import { browserWithCamera, member, person, PHONE, qrImage, staffIn, signIn, visitsLeft, type Member } from './kit';

/** Reception's phone, with its camera pointed at the member's QR code. */
async function deskWithCamera(
  browser: Parameters<typeof person>[0],
  m: Member,
): Promise<{ desk: Page; close: () => Promise<void> }> {
  const phone = await person(browser, PHONE);
  await signIn(phone, m.email);
  const cam = await browserWithCamera(await qrImage(phone, m.cardId));
  const desk = await person(cam, PHONE);
  await staffIn(desk, 'reception');
  return { desk, close: () => cam.close() };
}
const scan = (desk: Page) => desk.getByRole('button', { name: /Ieslēgt kameru|Skenēt nākamo/ }).click();

test('scans a membership, confirms one visit, and refuses the same booking twice', async ({ browser }) => {
  const m = await member('Krišjānis Kalniņš-Bērziņš');
  const { desk, close } = await deskWithCamera(browser, m);
  const uploads: string[] = [];
  desk.on(
    'request',
    (r) => r.method() === 'POST' && uploads.push(`${new URL(r.url()).pathname} ${(r.postData() ?? '').length}`),
  );

  await scan(desk);
  await expect(desk.getByRole('heading', { name: m.name })).toBeVisible({ timeout: 20_000 });
  await desk.screenshot({ path: 'test-results/shots/desk-1-card.png', fullPage: true });
  expect(await visitsLeft(m), 'scanning alone deducts nothing').toBe(8);
  await desk.getByRole('button', { name: 'Vārds un persona pie letes sakrīt' }).click();
  await expect(desk.getByRole('button', { name: /Apstiprināt apmeklējumu · 8 → 7/ })).toBeVisible();
  expect(await visitsLeft(m), 'the preview deducts nothing').toBe(8);
  await desk.screenshot({ path: 'test-results/shots/desk-2-confirm.png', fullPage: true });
  await desk.getByRole('button', { name: /8 → 7/ }).click();
  await expect(desk.getByRole('heading', { name: 'Apmeklējums norakstīts' })).toBeVisible();
  expect(await visitsLeft(m)).toBe(7);
  await desk.screenshot({ path: 'test-results/shots/desk-3-done.png', fullPage: true });
  // Only short JSON leaves the phone: no camera frames.
  expect(
    uploads.every((u) => Number(u.split(' ')[1]) < 400),
    uploads.join('\n'),
  ).toBe(true);

  await scan(desk);
  await expect(desk.getByText('Šī rezervācija jau ir reģistrēta.')).toBeVisible({ timeout: 20_000 });
  await close();
});

test('a lost answer is looked up and never deducts twice', async ({ browser }) => {
  const m = await member('Ilze Liepa');
  const { desk, close } = await deskWithCamera(browser, m);
  let lose = 2;
  // The server applies the visit, then the connection drops before the answer arrives.
  await desk.route('**/api/admin/cards/redeem', async (r) => {
    await r.fetch();
    if (lose-- > 0) return r.abort();
    return r.continue();
  });
  let offline = true;
  await desk.route('**/api/admin/card-operations/*', (r) => (offline ? r.abort() : r.continue()));
  await scan(desk);
  await desk.getByRole('button', { name: 'Vārds un persona pie letes sakrīt' }).click({ timeout: 20_000 });
  await desk.getByRole('button', { name: /8 → 7/ }).click();
  await expect(desk.getByRole('heading', { name: 'Nav zināms, vai darījums izdevās' })).toBeVisible();
  // Even a reload does not lose the unfinished confirmation.
  offline = false;
  await desk.reload();
  await expect(desk.getByRole('heading', { name: 'Apmeklējums norakstīts' })).toBeVisible();
  expect(await visitsLeft(m)).toBe(7);
  await close();
});

test('without a camera, the desk finds the card and needs the owner’s code', async ({ browser }) => {
  const m = await member('Pēteris Zariņš');
  const desk = await person(browser, PHONE);
  await staffIn(desk, 'reception');
  // This browser has no camera at all.
  await desk.getByRole('button', { name: 'Ieslēgt kameru' }).click();
  await expect(desk.getByText('Kamera nav pieejama')).toBeVisible();
  await desk.getByRole('searchbox').fill(m.email);
  await desk.getByRole('button', { name: 'Meklēt' }).click();
  await desk.getByRole('button', { name: /Pēteris Zariņš/ }).click();
  // The full name is not shown for a looked-up card, so nobody can "confirm" it from the screen.
  await expect(desk.getByRole('heading', { name: 'Pēteris Z.' })).toBeVisible();
  await desk.getByLabel('Kods no īpašnieka').fill('000000');
  await desk.getByRole('button', { name: 'Tālāk' }).click();
  await expect(desk.getByRole('alert').filter({ hasText: 'Kods' })).toBeVisible();
  expect(await visitsLeft(m)).toBe(8);

  const phone = await person(browser, PHONE);
  await signIn(phone, m.email);
  await phone.goto(`/lv/cards/${m.cardId}`);
  await phone.getByRole('button', { name: 'Saņemt kodu' }).click();
  await desk.getByLabel('Kods no īpašnieka').fill((await phone.locator('output').innerText()).trim());
  await desk.getByRole('button', { name: 'Tālāk' }).click();
  await desk.getByRole('button', { name: /8 → 7/ }).click();
  await expect(desk.getByRole('heading', { name: 'Apmeklējums norakstīts' })).toBeVisible();
});

test('offline, nothing can be started', async ({ browser }) => {
  const desk = await person(browser, PHONE);
  await staffIn(desk, 'reception');
  await desk.context().setOffline(true);
  await expect(desk.getByText(/Nav interneta|bezsaist/i)).toBeVisible();
  await expect(desk.getByRole('button', { name: 'Ieslēgt kameru' })).toBeDisabled();
});
