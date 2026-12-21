import { redemptionByKey } from '@/server/cards/redeem';
import { json, needStaff, route } from '@/server/http';

/** "id" is the idempotency key the desk used. It is all the desk still has after a timeout. */
export const GET = route(async (_req, p) => {
  const receipt = await redemptionByKey(await needStaff(), p.id!);
  return json(receipt ? { state: 'ALREADY_APPLIED', receipt } : { state: 'NOT_APPLIED' });
});
