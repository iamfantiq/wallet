import { issueCard, issueInput } from '@/server/cards/issue';
import { issueOptions } from '@/server/cards/queries';
import { body, json, kickJobs, needStaff, requestKey, route } from '@/server/http';

/** Customers and products for the wizard. */
export const GET = route(async (req) =>
  json(await issueOptions(await needStaff(), req.nextUrl.searchParams.get('q') ?? '')),
);
export const POST = route(async (req) => {
  const staff = await needStaff();
  const r = await issueCard(staff, await body(req, issueInput), requestKey(req));
  kickJobs();
  return json({ ...r.result, state: r.replayed ? 'ALREADY_APPLIED' : 'APPLIED' }, r.replayed ? 200 : 201);
});
