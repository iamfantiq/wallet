import { cookies } from 'next/headers';
import { z } from 'zod';
import { fail } from '@/lib/errors';
import { signIn, signOut } from '@/server/auth/sessions';
import { emailText } from '@/server/cards/issue';
import { body, clientIp, COOKIE, cookieOptions, json, route } from '@/server/http';

const kind = (v?: string) => (v === 'customer' || v === 'staff' ? v : fail('NOT_FOUND'));
export const POST = route(async (req, p) => {
  const k = kind(p.kind);
  const b = await body(req, z.object({ email: emailText, code: z.string().regex(/^\d{6}$/) }));
  const token = await signIn(k, b.email, b.code, clientIp(req));
  const age = k === 'staff' ? 12 * 3600 : 30 * 86_400;
  (await cookies()).set(COOKIE[k], token, cookieOptions(age, k === 'staff' ? 'strict' : 'lax'));
  return json({ ok: true });
});
export const DELETE = route(async (_req, p) => {
  const k = kind(p.kind);
  const jar = await cookies();
  await signOut(jar.get(COOKIE[k])?.value);
  jar.delete(COOKIE[k]);
  return json({ ok: true });
});
