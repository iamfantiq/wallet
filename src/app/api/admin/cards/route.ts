import { listCards, listInput } from '@/server/cards/queries';
import { json, needStaff, route } from '@/server/http';

export const GET = route(async (req) => {
  const q = Object.fromEntries([...req.nextUrl.searchParams].filter(([, v]) => v !== ''));
  return json(await listCards(await needStaff(), listInput.parse(q)));
});
