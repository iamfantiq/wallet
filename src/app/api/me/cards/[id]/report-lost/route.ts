import { reportLost } from '@/server/cards/manage';
import { json, kickJobs, needCustomer, route, uuid } from '@/server/http';

export const POST = route(async (_req, p) => {
  await reportLost(await needCustomer(), uuid(p.id));
  kickJobs();
  return json({ ok: true });
});
