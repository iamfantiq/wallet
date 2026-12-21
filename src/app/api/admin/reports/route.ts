import { reports } from '@/server/cards/queries';
import { health } from '@/server/cards/health';
import { json, needStaff, route } from '@/server/http';

export const GET = route(async () => json({ ...(await reports(await needStaff())), health: await health() }));
