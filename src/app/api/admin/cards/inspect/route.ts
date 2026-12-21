import { cardSource, inspect } from '@/server/cards/redeem';
import { body, json, needStaff, route } from '@/server/http';

export const POST = route(async (req) => json(await inspect(await needStaff(), await body(req, cardSource))));
