import { cookies } from 'next/headers';
import { orderForBuyer } from '@/server/cards/gifts';
import { COOKIE, currentCustomer, json, route, uuid } from '@/server/http';

export const GET = route(async (_req, p) =>
  json(await orderForBuyer(uuid(p.id), (await cookies()).get(COOKIE.buyer)?.value, await currentCustomer())),
);
