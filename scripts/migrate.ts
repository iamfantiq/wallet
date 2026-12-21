import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '@/config/env';
import { closePool, many, pool, transaction } from '@/server/db';

const dir = join(process.cwd(), 'db/migrations');

export async function migrate(direction: 'up' | 'down') {
  await pool().query(
    'create table if not exists public.cards_schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  const applied = (
    await many<{ name: string }>(pool(), 'select name from public.cards_schema_migrations order by name')
  ).map((r) => r.name);
  const all = readdirSync(dir)
    .filter((f) => f.endsWith('.up.sql'))
    .map((f) => f.replace('.up.sql', ''))
    .sort();
  // Down undoes one step at a time.
  const todo = direction === 'up' ? all.filter((n) => !applied.includes(n)) : applied.slice(-1);
  for (const name of todo) {
    await transaction(async (tx) => {
      await tx.query(readFileSync(join(dir, `${name}.${direction}.sql`), 'utf8'));
      await tx.query(
        direction === 'up'
          ? 'insert into public.cards_schema_migrations (name) values ($1)'
          : 'delete from public.cards_schema_migrations where name = $1',
        [name],
      );
    });
    console.log(`${direction}: ${name}`);
  }
  if (!todo.length) console.log('nothing to do');
  if (direction === 'up' && env().APP_ENV !== 'production' && env().RESERVATIONS_ADAPTER === 'fixture') {
    await pool().query(readFileSync(join(process.cwd(), 'src/server/fixture/schema.sql'), 'utf8'));
    console.log('local booking stand-in ready');
  }
}
if (process.argv[1]?.endsWith('migrate.ts')) {
  const d = process.argv[2] === 'down' ? 'down' : 'up';
  migrate(d)
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    })
    .finally(closePool);
}
