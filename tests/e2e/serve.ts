import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import pg from 'pg';
import { makeTestSigning } from '../support/certs';
import { E2E_ENV, OFF_PORT, PORT } from './env';

/** Prepares a clean database and starts the production build. "off" starts it with every switch off. */
const off = process.argv[2] === 'off';
if (!existsSync('.next/BUILD_ID'))
  throw new Error('Run "npm run build" first: browser tests use the production build.');
Object.assign(process.env, E2E_ENV);

let extra: Record<string, string>;
if (off) {
  extra = Object.fromEntries(Object.keys(E2E_ENV).flatMap((k) => (k.startsWith('FEATURE_') ? [[k, 'false']] : [])));
  Object.assign(extra, { RESERVATIONS_ADAPTER: 'disabled', APP_BASE_URL: `http://localhost:${OFF_PORT}` });
} else {
  const admin = new pg.Client({ connectionString: E2E_ENV.TEST_DATABASE_BASE });
  await admin.connect();
  await admin.query('drop database if exists cards_e2e with (force)');
  await admin.query('create database cards_e2e');
  await admin.end();
  const { migrate } = await import('../../scripts/migrate');
  const { closePool, transaction } = await import('@/server/db');
  const { seedCatalogue, seedStaff } = await import('@/server/fixture/seed');
  await migrate('up');
  await transaction(async (tx) => {
    await seedCatalogue(tx);
    await seedStaff(tx, 'proballer-arena');
  });
  await closePool();
  const s = makeTestSigning();
  extra = {
    FEATURE_APPLE_WALLET: 'true',
    APPLE_WWDR_CERT: s.wwdr,
    APPLE_MEMBER_CERT: s.member.cert,
    APPLE_MEMBER_KEY: s.member.key,
    APPLE_GIFT_CERT: s.gift.cert,
    APPLE_GIFT_KEY: s.gift.key,
  };
}
const child = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'start', '-p', String(off ? OFF_PORT : PORT)],
  {
    stdio: 'inherit',
    env: { ...process.env, ...extra },
  },
);
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => child.kill(sig));
child.on('exit', (c) => process.exit(c ?? 0));
