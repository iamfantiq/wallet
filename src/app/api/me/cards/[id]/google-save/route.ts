import { googleSaveLink } from '@/server/providers/google';
import { json, needCustomer, route, uuid } from '@/server/http';

export const POST = route(async (_req, p) => json(await googleSaveLink(await needCustomer(), uuid(p.id))));
