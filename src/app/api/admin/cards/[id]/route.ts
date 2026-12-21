import { cardForStaff } from '@/server/cards/queries';
import { json, needStaff, route, uuid } from '@/server/http';

export const GET = route(async (_req, p) => json(await cardForStaff(await needStaff(), uuid(p.id))));
