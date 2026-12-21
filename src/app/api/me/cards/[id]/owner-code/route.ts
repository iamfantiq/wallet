import { ownerCodeForAccount } from '@/server/cards/redeem';
import { json, needCustomer, route, uuid } from '@/server/http';

export const POST = route(async (_req, p) => json(await ownerCodeForAccount(await needCustomer(), uuid(p.id))));
