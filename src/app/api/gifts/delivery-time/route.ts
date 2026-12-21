import { z } from 'zod';
import { deliveryInstant, orderInput } from '@/server/cards/gifts';
import { body, json, route } from '@/server/http';

/** Checks a chosen delivery time before the review step. Riga clock changes are decided here, not in the browser. */
export const POST = route(async (req) => {
  const { delivery } = await body(req, z.object({ delivery: orderInput.shape.delivery }));
  return json({ at: deliveryInstant(delivery) });
});
