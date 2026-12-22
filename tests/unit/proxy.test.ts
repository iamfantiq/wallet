import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideEnv } from '@/config/env';
import { proxy } from '@/proxy';

const PASSWORD = 'tests-only: pārole';
const ask = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://cards.test${path}`, { headers }));
const basic = (p: string) => ({ authorization: `Basic ${Buffer.from(`anyone:${p}`).toString('base64')}` });

describe('password for a hosted test site', () => {
  afterEach(() => overrideEnv({ SITE_PASSWORD: undefined }));
  it('is off unless a password is set', () => {
    expect(ask('/lv/cards').status).toBe(200);
  });
  it('closes pages, the test inbox and the API', () => {
    overrideEnv({ SITE_PASSWORD: PASSWORD });
    for (const path of [
      '/',
      '/lv/cards',
      '/dev/mail',
      '/dev/checkout/x',
      '/api/me/cards',
      '/api/admin/cards',
      '/api/wallet/appleX',
    ])
      expect(ask(path).status, path).toBe(401);
    expect(ask('/dev/mail', basic('wrong')).status).toBe(401);
    expect(ask('/dev/mail', { cookie: 'pb_site=guess' }).status).toBe(401);
    expect(ask('/api/wallet/apple/../../../dev/mail').status).toBe(401);
    expect(ask('/api/wallet/apple/%2e%2e/%2e%2e/admin/cards').status).toBe(401);
  });
  it('remembers the right password without storing it in the cookie', () => {
    overrideEnv({ SITE_PASSWORD: PASSWORD });
    const first = ask('/lv/cards', basic(PASSWORD));
    expect(first.status).toBe(200);
    const cookie = first.cookies.get('pb_site')!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'lax' });
    expect(cookie.value).not.toContain('tests-only');
    expect(ask('/lv/cards', { cookie: `pb_site=${cookie.value}` }).status).toBe(200);
    overrideEnv({ SITE_PASSWORD: 'another password' });
    expect(ask('/lv/cards', { cookie: `pb_site=${cookie.value}` }).status).toBe(401);
  });
  it('lets Wallet, webhooks and jobs reach their own checks', () => {
    overrideEnv({ SITE_PASSWORD: PASSWORD });
    for (const path of ['/api/wallet/apple/v1/log', '/api/webhooks/stripe', '/api/internal/jobs'])
      expect(ask(path).status, path).toBe(200);
  });
});
