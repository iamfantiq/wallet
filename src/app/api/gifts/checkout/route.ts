import { cookies } from 'next/headers';
import { randomToken } from '@/lib/crypto';
import { orderInput, startCheckout } from '@/server/cards/gifts';
import { body, clientIp, COOKIE, cookieOptions, json, requestKey, route } from '@/server/http';

export const POST = route(async (req) => {
  const input = await body(req, orderInput);
  const jar = await cookies();
  // Ties the order to this browser, so the buyer can follow it without an account.
  const buyer = jar.get(COOKIE.buyer)?.value ?? randomToken();
  const r = await startCheckout(input, buyer, requestKey(req), clientIp(req));
  jar.set(COOKIE.buyer, buyer, cookieOptions(90 * 86_400));
  return json(r);
});
