import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTestSigning } from '../tests/support/certs';

/** Creates .env.local with fresh keys and self-signed test certificates. Never overwrites an existing file. */
const target = join(process.cwd(), '.env.local');
if (existsSync(target)) {
  console.error('.env.local already exists. Delete it first if you want a fresh one.');
  process.exit(1);
}
const dir = join(process.cwd(), 'var/certs');
mkdirSync(dir, { recursive: true });
const s = makeTestSigning();
const save = (name: string, body: string) => {
  writeFileSync(join(dir, name), body, { mode: 0o600 });
  return `file:${join(dir, name)}`;
};
const values: Record<string, string> = {
  CARDS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  CARDS_DIGEST_KEY: randomBytes(32).toString('base64'),
  JOB_RUNNER_SECRET: randomBytes(24).toString('hex'),
  APPLE_WWDR_CERT: save('wwdr.pem', s.wwdr),
  APPLE_MEMBER_CERT: save('member-cert.pem', s.member.cert),
  APPLE_MEMBER_KEY: save('member-key.pem', s.member.key),
  APPLE_GIFT_CERT: save('gift-cert.pem', s.gift.cert),
  APPLE_GIFT_KEY: save('gift-key.pem', s.gift.key),
  APPLE_TEAM_ID: 'TESTTEAM01',
  APPLE_PASS_TYPE_MEMBER: 'pass.lv.proballer.member.test',
  APPLE_PASS_TYPE_GIFT: 'pass.lv.proballer.gift.test',
};
const local: Record<string, string> = {
  APP_ENV: 'development',
  DATABASE_URL: 'postgres://cards:cards@127.0.0.1:5432/cards_dev',
  RESERVATIONS_ADAPTER: 'fixture',
  FEATURE_CARDS: 'true',
  FEATURE_DESK_ISSUE: 'true',
  FEATURE_APPLE_WALLET: 'true',
  FEATURE_GIFT_SALES: 'true',
  FEATURE_SCHEDULED_EMAIL: 'true',
  FEATURE_BATCH_ISSUE: 'true',
  GIFT_TERMS_VERSION: 'development-only',
  GIFT_TERMS_URL: 'http://localhost:3100/lv/gifts',
};
let text = readFileSync(join(process.cwd(), '.env.example'), 'utf8');
for (const [k, v] of Object.entries({ ...values, ...local })) {
  if (!new RegExp(`^${k}=`, 'm').test(text)) throw new Error(`${k} is missing from .env.example`);
  text = text.replace(new RegExp(`^${k}=.*$`, 'm'), () => `${k}=${v}`);
}
writeFileSync(target, text, { mode: 0o600 });
console.log('Wrote .env.local with new keys and TEST certificates. iPhones will refuse passes signed with them.');
