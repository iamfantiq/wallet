import { prepare, prepareInput } from '@/server/cards/redeem';
import { body, json, needStaff, route } from '@/server/http';

export const POST = route(async (req) => json(await prepare(await needStaff(), await body(req, prepareInput))));
