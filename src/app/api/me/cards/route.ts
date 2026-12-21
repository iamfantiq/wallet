import { myCards } from '@/server/cards/queries';
import { json, needCustomer, route } from '@/server/http';

export const GET = route(async () => json({ cards: await myCards(await needCustomer()) }));
