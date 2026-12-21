import pg from 'pg';
import { env } from '@/config/env';

// bigint columns are counters well inside the safe range.
pg.types.setTypeParser(20, (v) => Number(v));

export type Tx = pg.PoolClient;
type Queryable = Pick<pg.PoolClient, 'query'>;

const g = globalThis as unknown as { __cardsPool?: pg.Pool };
export function pool(): pg.Pool {
  return (g.__cardsPool ??= new pg.Pool({ connectionString: env().DATABASE_URL, max: 10 }));
}
export async function closePool() {
  await g.__cardsPool?.end();
  g.__cardsPool = undefined;
}

/** One transaction. Deadlock and serialization failures are safe to retry because nothing was committed. */
export async function transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const c = await pool().connect();
    try {
      await c.query('begin');
      const out = await work(c);
      await c.query('commit');
      return out;
    } catch (e) {
      await c.query('rollback').catch(() => {});
      const code = (e as { code?: string }).code;
      if ((code === '40P01' || code === '40001') && attempt < 4) continue;
      throw e;
    } finally {
      c.release();
    }
  }
}
export async function many<T>(q: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query(sql, params)).rows as T[];
}
export async function maybe<T>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await many<T>(q, sql, params))[0];
}
export async function one<T>(q: Queryable, sql: string, params: unknown[] = []): Promise<T> {
  const row = await maybe<T>(q, sql, params);
  if (!row) throw new Error('Expected a row');
  return row;
}
