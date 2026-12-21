import { z } from 'zod';
import { fail } from '@/lib/errors';
import { renewInput, renewMembership } from '@/server/cards/issue';
import { actionInput, cardAction } from '@/server/cards/manage';
import { sendOwnerCode } from '@/server/cards/redeem';
import { requirePermission } from '@/server/auth/sessions';
import { retryFailed } from '@/server/jobs';
import { body, json, kickJobs, needStaff, requestKey, route, uuid } from '@/server/http';

const SIMPLE = ['suspend', 'resume', 'replace', 'resend', 'adjust'];
export const POST = route(async (req, p) => {
  const staff = await needStaff();
  const id = uuid(p.id);
  const data = await body(req, z.record(z.string(), z.unknown()));
  let result: unknown;
  if (p.action === 'renew') result = (await renewMembership(staff, id, renewInput.parse(data), requestKey(req))).result;
  else if (p.action === 'owner-code') result = await sendOwnerCode(staff, id);
  else if (p.action === 'retry') {
    requirePermission(staff, 'cards.resend');
    result = { requeued: await retryFailed(id) };
  } else if (SIMPLE.includes(p.action!))
    result = (await cardAction(staff, id, actionInput.parse({ ...data, action: p.action }), requestKey(req))).result;
  else fail('NOT_FOUND');
  kickJobs();
  return json(result);
});
