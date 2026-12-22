import { NextResponse } from 'next/server';
import { AppError } from '@/lib/errors';
import { env } from '@/config/env';
import { log, safeError } from '@/lib/log';
import { APPLE_MIME } from '@/server/providers/apple/pass';
import { applePassFor } from '@/server/providers/apple/service';
import { needCustomer, PRIVATE_HEADERS, route, uuid } from '@/server/http';

export const GET = route(async (req, p) => {
  const id = uuid(p.id);
  try {
    const pass = await applePassFor(await needCustomer(), id);
    return new Response(new Uint8Array(pass), {
      headers: {
        ...PRIVATE_HEADERS,
        'Content-Type': APPLE_MIME,
        'Content-Disposition': 'inline; filename="proballer.pkpass"',
      },
    });
  } catch (e) {
    // Someone who tapped the button gets the card page with an explanation, not a page of JSON.
    if (!req.headers.get('accept')?.includes('text/html')) throw e;
    if (!(e instanceof AppError)) log.error('apple pass could not be built', { stage: safeError(e) });
    const l = req.nextUrl.searchParams.get('l') === 'en' ? 'en' : 'lv';
    return NextResponse.redirect(`${env().APP_BASE_URL}/${l}/cards/${id}?wallet=failed`, {
      status: 303,
      headers: PRIVATE_HEADERS,
    });
  }
});
