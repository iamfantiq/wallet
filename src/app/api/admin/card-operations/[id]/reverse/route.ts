import { reverseInput, reverseOperation } from '@/server/cards/manage';
import { body, json, kickJobs, needStaff, requestKey, route, uuid } from '@/server/http';

export const POST = route(async (req, p) => {
  const staff = await needStaff();
  const r = await reverseOperation(staff, uuid(p.id), await body(req, reverseInput), requestKey(req));
  kickJobs();
  return json(r.result);
});
