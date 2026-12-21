import { z } from 'zod';
import { env, isLocal } from '@/config/env';
import { fail } from '@/lib/errors';
import { simulate } from '@/server/providers/payments/simulated';
import { body, json, route } from '@/server/http';

/** Local only. Changes the simulated payment and delivers its signed event to the real webhook route. */
export const POST = route(async (req, p) => {
  if (!isLocal() || env().PAYMENTS_PROVIDER !== 'simulated') fail('NOT_FOUND');
  const { outcome } = await body(
    req,
    z.object({ outcome: z.enum(['paid', 'failed', 'expired', 'refund', 'partial_refund', 'dispute']) }),
  );
  const e = await simulate(p.id!, outcome);
  const r = await fetch(new URL('/api/webhooks/stripe', req.nextUrl.origin), {
    method: 'POST',
    body: e.body,
    headers: { 'stripe-signature': e.signature },
  });
  return json({ delivered: r.ok });
});
