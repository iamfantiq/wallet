import { deliverMembership } from '@/server/cards/issue';
import { ownedCard } from '@/server/cards/queries';
import { transaction } from '@/server/db';
import { limit } from '@/server/rate-limit';
import { json, kickJobs, needCustomer, requestKey, route, uuid } from '@/server/http';

/** For desktop: emails a link to the card page to the address already on the account. */
export const POST = route(async (req, p) => {
  const s = await needCustomer();
  const id = uuid(p.id);
  const key = requestKey(req);
  await limit(`send-link:${s.customerRef}`, 5, 3600);
  await transaction(async (tx) => {
    await ownedCard(tx, s, id);
    await deliverMembership(tx, id, 'add_link', `add:${id}:${key}`);
  });
  kickJobs();
  return json({ ok: true });
});
