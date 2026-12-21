import { fail } from '@/lib/errors';
import { keyedDigest } from '@/lib/crypto';
import { one, pool } from './db';

/** Fixed window kept in the database, so it holds across server instances. The bucket name is hashed. */
export async function limit(bucket: string, max: number, seconds: number) {
  const { hits } = await one<{ hits: number }>(
    pool(),
    `insert into cards.rate_limits (bucket, window_start)
     values ($1, to_timestamp(floor(extract(epoch from now()) / $2::int) * $2::int))
     on conflict (bucket, window_start) do update set hits = cards.rate_limits.hits + 1 returning hits`,
    [keyedDigest('rate', bucket).toString('base64url'), seconds],
  );
  if (hits > max) fail('RATE_LIMITED', { retryAfter: seconds });
}
