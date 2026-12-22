import { timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { env } from '@/config/env';
import { keyedDigest } from '@/lib/crypto';

const COOKIE = 'pb_site';
/** Called by Apple, Stripe and the scheduler, which cannot type a password. Each route checks its own caller. */
const MACHINES = /^\/api\/(wallet\/apple|webhooks|internal)\//;

const equal = (value: string | undefined, password: string) =>
  value !== undefined && timingSafeEqual(keyedDigest('site', value), keyedDigest('site', password));

/** One shared password for a hosted test site. Off unless SITE_PASSWORD is set. */
function gate(req: NextRequest): { open: boolean; remember?: string } {
  const password = env().SITE_PASSWORD;
  if (!password || MACHINES.test(req.nextUrl.pathname)) return { open: true };
  const pass = keyedDigest('site-cookie', password).toString('base64url');
  if (equal(req.cookies.get(COOKIE)?.value, pass)) return { open: true };
  const basic = /^Basic (.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const given = basic && Buffer.from(basic, 'base64').toString('utf8');
  // The user name does not matter. Only the part after the first colon counts.
  return given && equal(given.slice(given.indexOf(':') + 1), password)
    ? { open: true, remember: pass }
    : { open: false };
}

/** Closes test sites, and passes the locale in the path to the root layout, which sets the page language. */
export function proxy(req: NextRequest) {
  const { open, remember } = gate(req);
  if (!open)
    return new NextResponse('Password required', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="ProBaller test", charset="UTF-8"', 'Cache-Control': 'no-store' },
    });
  const headers = new Headers(req.headers);
  headers.set('x-cards-locale', req.nextUrl.pathname.startsWith('/en') ? 'en' : 'lv');
  const res = NextResponse.next({ request: { headers } });
  if (remember)
    res.cookies.set(COOKIE, remember, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env().APP_BASE_URL.startsWith('https://'),
      path: '/',
      maxAge: 30 * 86400,
    });
  return res;
}
// Everything except the framework's own static files.
export const config = { matcher: ['/((?!_next/static|_next/image).*)'] };
