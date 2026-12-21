import { batchInput, issueBatch } from '@/server/cards/batch';
import { body, json, kickJobs, needStaff, requestKey, route } from '@/server/http';

export const POST = route(async (req) => {
  const staff = await needStaff();
  const r = await issueBatch(staff, await body(req, batchInput, 200_000), requestKey(req));
  kickJobs();
  return json(r);
});
