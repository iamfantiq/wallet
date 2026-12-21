const on = 'true';
const base = process.env.TEST_DATABASE_URL ?? 'postgres://cards:cards@127.0.0.1:5432/cards_test';
process.env.TEST_DATABASE_BASE = base;
Object.assign(process.env, {
  APP_ENV: 'test',
  APP_BASE_URL: 'http://localhost:3100',
  DATABASE_URL: `${base}_${process.env.VITEST_POOL_ID ?? '1'}`,
  RESERVATIONS_ADAPTER: 'fixture',
  FEATURE_CARDS: on,
  FEATURE_DESK_ISSUE: on,
  FEATURE_APPLE_WALLET: on,
  FEATURE_GOOGLE_WALLET: on,
  FEATURE_GIFT_SALES: on,
  FEATURE_SCHEDULED_EMAIL: on,
  FEATURE_BATCH_ISSUE: on,
  GIFT_TERMS_VERSION: 't1',
  GIFT_TERMS_URL: 'http://localhost:3100/terms',
  APPLE_TEAM_ID: 'TESTTEAM01',
  APPLE_PASS_TYPE_MEMBER: 'pass.test.member',
  APPLE_PASS_TYPE_GIFT: 'pass.test.gift',
  GOOGLE_ISSUER_ID: '3388000000000000001',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'wallet@example.test',
});
