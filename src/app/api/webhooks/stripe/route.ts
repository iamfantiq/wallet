import type { NextRequest } from 'next/server';
import { log } from '@/lib/log';
import { acceptPaymentEvent } from '@/server/cards/gifts';
import { json, kickJobs } from '@/server/http';
import { payments } from '@/server/providers/payments';

/**
 * Called by the payment provider, so there is no session or origin check: the signature is the proof.
 * It works even when gift sales are switched off, because refunds and late payments still arrive.
 */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  let event;
  try {
    event = payments().readEvent(raw, req.headers.get('stripe-signature') ?? '');
  } catch {
    log.warn('payment event rejected', { event: 'bad_signature' });
    return json({ error: 'BAD_REQUEST' }, 400);
  }
  try {
    const result = await acceptPaymentEvent(event);
    if (result === 'stored') kickJobs();
    return json({ result });
  } catch {
    // Not stored, so not acknowledged. The provider will send it again.
    log.error('payment event could not be stored', { event: event.type });
    return json({ error: 'INTERNAL' }, 500);
  }
}
