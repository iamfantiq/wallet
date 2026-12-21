import { cookies } from 'next/headers';
import { fail } from '@/lib/errors';
import { renewClaimLink } from '@/server/cards/gifts';
import { clientIp, COOKIE, json, kickJobs, route } from '@/server/http';

export const POST = route(async (req) => {
  await renewClaimLink((await cookies()).get(COOKIE.claim)?.value ?? fail('NOT_FOUND'), clientIp(req));
  kickJobs();
  return json({ sent: true });
});
