import { join } from 'node:path';

export const PORT = 3210;
export const OFF_PORT = 3211;
export const BASE = `http://localhost:${PORT}`;
export const STATE = join(process.cwd(), 'test-results/state');
const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://cards:cards@127.0.0.1:5432/cards_test');
url.pathname = '/cards_e2e';

/** A throwaway local database, so these keys protect nothing. */
export const E2E_ENV = {
  APP_ENV: 'test',
  APP_BASE_URL: BASE,
  DEFAULT_LOCALE: 'lv',
  DATABASE_URL: url.href,
  TEST_DATABASE_BASE: new URL('/postgres', url).href,
  CARDS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  CARDS_DIGEST_KEY: Buffer.alloc(32, 2).toString('base64'),
  RESERVATIONS_ADAPTER: 'fixture',
  PAYMENTS_PROVIDER: 'simulated',
  MAIL_PROVIDER: 'sink',
  FEATURE_CARDS: 'true',
  FEATURE_DESK_ISSUE: 'true',
  // The server gets this with freshly made test certificates (serve.ts). The tests themselves sign nothing.
  FEATURE_APPLE_WALLET: 'false',
  FEATURE_GOOGLE_WALLET: 'false',
  FEATURE_GIFT_SALES: 'true',
  FEATURE_SCHEDULED_EMAIL: 'true',
  FEATURE_BATCH_ISSUE: 'true',
  CARDS_REDEMPTION_PAUSED: 'false',
  GIFT_PRESETS_CENTS: '2500,5000,10000',
  GIFT_TERMS_VERSION: 't1',
  GIFT_TERMS_URL: `${BASE}/terms`,
  APPLE_SIGNING_MODE: 'test',
  APPLE_TEAM_ID: 'TESTTEAM01',
  APPLE_PASS_TYPE_MEMBER: 'pass.test.member',
  APPLE_PASS_TYPE_GIFT: 'pass.test.gift',
  APPLE_APNS_ENABLED: 'false',
};
