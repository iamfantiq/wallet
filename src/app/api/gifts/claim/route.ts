import { cookies } from 'next/headers';
import { fail } from '@/lib/errors';
import { claimGift } from '@/server/cards/gifts';
import { COOKIE, json, kickJobs, needCustomer, route } from '@/server/http';

export const POST = route(async () => {
  const s = await needCustomer();
  const jar = await cookies();
  const r = await claimGift(s, jar.get(COOKIE.claim)?.value ?? fail('NOT_FOUND'));
  jar.delete(COOKIE.claim);
  kickJobs();
  return json(r);
});
