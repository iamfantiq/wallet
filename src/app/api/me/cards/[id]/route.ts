import { myCard } from '@/server/cards/queries';
import { json, needCustomer, route, uuid } from '@/server/http';

export const GET = route(async (_req, p) => json(await myCard(await needCustomer(), uuid(p.id))));
