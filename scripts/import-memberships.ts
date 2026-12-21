import { readFileSync } from 'node:fs';
import { closePool, maybe, transaction } from '@/server/db';
import { ensureMembershipCard } from '@/server/cards/issue';
import { reservations } from '@/server/reservations';
import { AppError } from '@/lib/errors';

/**
 * Creates cards for memberships that already exist. Input: a text file with one membership reference per
 * line. Shows what would happen unless --apply is given. Sends no messages and grants no visits.
 */
const file = process.argv[2];
const apply = process.argv.includes('--apply');
if (!file || file.startsWith('--')) {
  console.error('Usage: npm run import:memberships -- <file> [--apply]');
  process.exit(2);
}
const refs = [
  ...new Set(
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  ),
];
const count = { created: 0, existing: 0, missing: 0 };
for (const ref of refs) {
  try {
    await transaction(async (tx) => {
      if (apply) {
        const r = await ensureMembershipCard(tx, ref, 'lv');
        count[r.created ? 'created' : 'existing']++;
        return;
      }
      if (!(await reservations().membership(tx, ref))) throw new AppError('NOT_FOUND');
      count[
        (await maybe(tx, 'select 1 from cards.cards where entitlement_ref = $1', [ref])) ? 'existing' : 'created'
      ]++;
    });
  } catch (e) {
    if (!(e instanceof AppError && e.code === 'NOT_FOUND')) throw e;
    count.missing++;
    console.log(`Not found: ${ref}`);
  }
}
console.log(apply ? 'Applied:' : 'Dry run (add --apply to create):', count);
await closePool();
