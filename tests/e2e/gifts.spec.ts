import { expect, test } from '@playwright/test';
import { browserWithCamera, enterCode, address, mailTo, person, PHONE, qrImage, staffIn } from './kit';

test('gift: buy, cancel, pay, claim, spend €22 of €50, reverse', async ({ browser }) => {
  const [buyer, friend] = [address('buyer'), address('friend')];
  const shop = await person(browser, PHONE);
  await shop.goto('/lv/gifts');
  await shop.getByRole('radio', { name: 'Nakts' }).check();
  await expect(shop.locator('.pass .big')).toHaveText(/50\s€/);
  await shop.getByRole('button', { name: 'Turpināt' }).click();
  // Missing fields are named, and the first one gets the focus.
  await shop.getByRole('button', { name: 'Turpināt' }).click();
  await expect(shop.getByLabel('Jūsu e-pasts')).toBeFocused();
  await shop.getByLabel('Jūsu e-pasts').fill(buyer);
  await shop.getByLabel('Saņēmēja vārds').fill('Žanete Ķēniņa');
  await shop.getByLabel('Saņēmēja e-pasts').fill(friend);
  await shop.getByLabel(/No kā/).fill('Mārtiņš');
  await shop.getByLabel(/Vēlējums/).fill('Daudz laimes! 🏀\n<b>Spēlējam?</b>');
  await shop.getByRole('button', { name: 'Turpināt' }).click();
  await shop.getByRole('checkbox', { name: /Piekrītu/ }).check();
  await shop.getByRole('button', { name: /Apmaksāt/ }).click();

  await shop.waitForURL(/dev\/checkout/);
  await shop.getByRole('link', { name: 'Cancel and go back' }).click();
  await expect(shop.getByText('Maksājums tika atcelts')).toBeVisible();
  await shop.getByRole('button', { name: 'Turpināt' }).click();
  await expect(shop.getByLabel('Saņēmēja vārds')).toHaveValue('Žanete Ķēniņa');
  await shop.getByRole('button', { name: 'Turpināt' }).click();
  await shop.getByRole('checkbox', { name: /Piekrītu/ }).check();
  await shop.getByRole('button', { name: /Apmaksāt/ }).click();
  await shop.getByRole('button', { name: 'Pay', exact: true }).click();
  await expect(shop.getByRole('heading', { name: 'Paldies' })).toBeVisible();
  await shop.screenshot({ path: 'test-results/shots/gift-order.png', fullPage: true });
  const order = await shop.content();
  expect(order).not.toContain(friend);
  expect(await mailTo(buyer, /pirkuma apstiprinājums/)).not.toContain('/gifts/claim');

  // The order is visible only in the buyer's browser.
  const stranger = await person(browser);
  await stranger.goto(shop.url());
  await expect(stranger.getByRole('heading', { name: 'Pasūtījums nav atrasts' })).toBeVisible();

  const link = /https?:\S+\/gifts\/claim#\S+/.exec(await mailTo(friend, /dāvanu karte/))![0];
  await stranger.goto(link);
  await expect(stranger).toHaveURL(/\/gifts\/claim$/);
  await enterCode(stranger, address('other'));
  await stranger.getByRole('button', { name: 'Pieņemt dāvanu' }).click();
  await expect(stranger.getByRole('alert').filter({ hasText: 'f•••@example.test' })).toBeVisible();

  const phone = await person(browser, PHONE);
  await phone.goto(link);
  await expect(phone.getByText('Daudz laimes! 🏀')).toBeVisible();
  await expect(phone.getByText('<b>Spēlējam?</b>')).toBeVisible();
  await phone.screenshot({ path: 'test-results/shots/gift-claim.png', fullPage: true });
  await enterCode(phone, friend);
  await phone.getByRole('button', { name: 'Pieņemt dāvanu' }).click();
  await phone.waitForURL(/\/lv\/cards\/[0-9a-f-]{36}/);
  const cardId = phone.url().split('/').pop()!;
  await stranger.goto(link);
  await expect(stranger.getByRole('heading', { name: /jau ir pieņemta/ })).toBeVisible();

  const cam = await browserWithCamera(await qrImage(phone, cardId));
  const desk = await person(cam, PHONE);
  await staffIn(desk, 'manager');
  await desk.getByRole('button', { name: 'Ieslēgt kameru' }).click();
  await desk.getByLabel('Kas tiek pirkts').fill('Laukuma noma', { timeout: 20_000 });
  await desk.getByLabel(/Pirkuma summa/).fill('22');
  // The scan alone is not enough to spend a gift: the owner shows a code.
  await phone.getByRole('button', { name: 'Saņemt kodu' }).click();
  await desk.getByLabel('Kods no īpašnieka').fill((await phone.locator('output').innerText()).trim());
  await desk.getByRole('button', { name: 'Tālāk' }).click();
  await desk.screenshot({ path: 'test-results/shots/gift-confirm.png', fullPage: true });
  await desk.getByRole('button', { name: /22\s€ · 50\s€ → 28\s€/ }).click();
  await expect(desk.getByRole('heading', { name: 'Dāvanu karte izmantota' })).toBeVisible();
  await phone.reload();
  await expect(phone.locator('.pass .big')).toHaveText(/28\s€/);

  await desk.goto(`/lv/admin/cards/${cardId}`);
  await expect(desk.getByRole('heading', { name: 'Žanete Ķēniņa' })).toBeVisible();
  await desk.locator('summary', { hasText: /^Atcelt/ }).click();
  await desk.getByLabel('Iemesls').last().fill('Kļūda');
  await desk.locator('details[open]').getByRole('button', { name: 'Apstiprināt' }).click();
  await expect(desk.getByText('+22 €')).toBeVisible();
  await phone.reload();
  await expect(phone.locator('.pass .big')).toHaveText(/50\s€/);
  await cam.close();
});

test('failed payments and impossible delivery times are explained', async ({ browser }) => {
  const page = await person(browser);
  await page.goto('/en/gifts');
  await page.getByRole('radio', { name: 'Other amount' }).check();
  await page.getByLabel('Other amount, €').fill('7');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/Enter an amount from €10 to €500/)).toBeVisible();
  await page.getByLabel('Other amount, €').fill('30');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('checkbox', { name: 'Send it to myself' }).check();
  await page.getByLabel('Your email').fill(address('me'));
  await page.getByLabel('Recipient’s name').fill('Me');
  await page.getByRole('radio', { name: 'On a date and time I choose' }).check();
  // The last Sunday of March in Riga jumps from 03:00 to 04:00.
  const year = new Date().getFullYear() + (new Date().getMonth() > 1 ? 1 : 0);
  const sunday = (month: number) => {
    const d = new Date(Date.UTC(year, month, 31));
    d.setUTCDate(31 - d.getUTCDay());
    return d.toISOString().slice(0, 10);
  };
  await page.getByLabel('Date', { exact: true }).fill(sunday(2));
  await page.getByLabel('Time (Riga time)').fill('03:30');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/this time does not exist/)).toBeVisible();
  await page.getByLabel('Date', { exact: true }).fill(sunday(9));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('radio', { name: 'The second' }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/03:30 \(Riga\)/)).toBeVisible();
  await page.getByRole('checkbox', { name: /I accept/ }).check();
  await page.getByRole('button', { name: 'Pay €30' }).click();
  await page.getByRole('button', { name: 'Payment fails' }).click();
  await expect(page.getByRole('heading', { name: 'The payment did not go through' })).toBeVisible();
});
