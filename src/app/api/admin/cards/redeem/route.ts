import { z } from 'zod';
import { redeem } from '@/server/cards/redeem';
import { body, json, kickJobs, needStaff, requestKey, route } from '@/server/http';

export const POST = route(async (req) => {
  const staff = await needStaff();
  const { confirmationId } = await body(req, z.object({ confirmationId: z.uuid() }));
  const r = await redeem(staff, confirmationId, requestKey(req));
  kickJobs();
  return json({ state: r.replayed ? 'ALREADY_APPLIED' : 'APPLIED', receipt: r.result });
});
