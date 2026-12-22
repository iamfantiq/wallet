import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { member, person, PHONE, signIn, staffIn } from './kit';

const NAME = 'Aleksandrs-Kristaps Vējoņkalniņš-Zemgalietis';
async function check(page: Page, path: string, shot: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over, `${path} at ${width}px is wider than the screen`).toBeLessThanOrEqual(0);
    if (width !== 768) await page.screenshot({ path: `test-results/shots/${shot}-${width}.png`, fullPage: true });
  }
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
    path,
  ).toEqual([]);
}
for (const l of ['lv', 'en'])
  test(`customer pages fit and are accessible (${l})`, async ({ browser }) => {
    const m = await member(NAME, 'pro');
    const page = await person(browser);
    await check(page, `/${l}/login`, `login-${l}`);
    await check(page, `/${l}/gifts`, `gifts-${l}`);
    await signIn(page, m.email, l);
    await check(page, `/${l}/cards`, `cards-${l}`);
    await check(page, `/${l}/cards/${m.cardId}`, `card-${l}`);
  });
test('staff pages fit and are accessible', async ({ browser }) => {
  const m = await member(NAME, 'base-xl');
  const page = await person(browser);
  await staffIn(page, 'manager');
  for (const [path, shot] of [
    ['/lv/admin/scan', 'scan'],
    ['/lv/admin/cards', 'list'],
    [`/lv/admin/cards/${m.cardId}`, 'detail'],
    ['/lv/admin/cards/issue', 'issue'],
    ['/lv/admin/cards/batch', 'batch'],
    ['/lv/admin/reports', 'reports'],
  ] as const)
    await check(page, path, shot);
});
test('the test site says where sign-in codes are', async ({ page }) => {
  for (const [path, email] of [
    ['/lv/login', 'anna@example.test'],
    ['/lv/admin/login', 'manager@example.test'],
  ] as const) {
    await page.goto(path);
    await expect(page.locator('.note')).toContainText(email);
    await expect(page.locator('.note a')).toHaveAttribute('href', '/dev/mail');
  }
});
test('works with the keyboard alone', async ({ browser }) => {
  const page = await person(browser, { ...PHONE, isMobile: false });
  await page.goto('/en/gifts');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.getByRole('radio', { name: '€50' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: '€100' })).toBeChecked();
  await page.keyboard.press('Enter');
  // Each step announces itself by moving the focus to its heading.
  await expect(page.getByRole('heading', { name: /Who is it for/ })).toBeFocused();
});
