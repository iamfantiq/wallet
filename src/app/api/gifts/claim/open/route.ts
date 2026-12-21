import { cookies } from 'next/headers';
import { z } from 'zod';
import { fail } from '@/lib/errors';
import { viewClaim } from '@/server/cards/gifts';
import { body, clientIp, COOKIE, cookieOptions, json, route } from '@/server/http';

/** Swaps the link's secret for a short-lived cookie, or re-reads the gift already in that cookie. */
export const POST = route(async (req) => {
  const { token } = await body(req, z.object({ token: z.string().max(100).optional() }));
  const jar = await cookies();
  const t = token ?? jar.get(COOKIE.claim)?.value ?? fail('NOT_FOUND');
  const view = await viewClaim(t, clientIp(req));
  if (token) jar.set(COOKIE.claim, token, cookieOptions(3600));
  return json(view);
});
