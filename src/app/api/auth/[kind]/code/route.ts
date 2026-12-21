import { z } from 'zod';
import { fail } from '@/lib/errors';
import { requestCode } from '@/server/auth/sessions';
import { emailText, localeText } from '@/server/cards/issue';
import { body, clientIp, json, route } from '@/server/http';

const kind = (v?: string) => (v === 'customer' || v === 'staff' ? v : fail('NOT_FOUND'));
export const POST = route(async (req, p) => {
  const b = await body(req, z.object({ email: emailText, locale: localeText }));
  await requestCode(kind(p.kind), b.email, b.locale, clientIp(req));
  return json({ sent: true });
});
