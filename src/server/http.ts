import { cookies } from 'next/headers';
import { after, NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { env } from '@/config/env';
import { AppError, fail } from '@/lib/errors';
import { log, safeError } from '@/lib/log';
import { customerSession, staffSession, type CustomerSession, type StaffSession } from './auth/sessions';
import { idempotencyKey } from './cards/issue';
import { runJobs } from './jobs';

export const COOKIE = {
  customer: 'pb_cards_session',
  staff: 'pb_staff_session',
  buyer: 'pb_gift_buyer',
  claim: 'pb_gift_claim',
} as const;

/** Nothing this module returns may be kept by a browser cache, a proxy or a CDN. */
export const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
};
export const cookieOptions = (maxAge: number, sameSite: 'lax' | 'strict' = 'lax') => ({
  httpOnly: true,
  sameSite,
  secure: env().APP_BASE_URL.startsWith('https://'),
  path: '/',
  maxAge,
});

/** The hosting platform sets these headers. Behind another proxy, make sure clients cannot supply them. */
export const clientIp = (req: Request) =>
  req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE_HEADERS });

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof AppError) return json({ error: e.code, details: e.details }, e.status);
  if (e instanceof z.ZodError)
    return json({ error: 'BAD_REQUEST', details: { fields: e.issues.map((i) => i.path.join('.') || i.code) } }, 400);
  log.error('request failed', { stage: safeError(e) });
  return json({ error: 'INTERNAL', details: {} }, 500);
}

type Params = Record<string, string>;
interface Options {
  /** Set to false for the module's own switch-independent routes. */
  gate?: boolean;
}
/** Wraps a route: feature gate, cross-site check for changes, typed errors, and private headers. */
export function route(work: (req: NextRequest, params: Params) => Promise<Response>, opts: Options = {}) {
  return async (req: NextRequest, ctx: { params: Promise<Params> }) => {
    try {
      if (opts.gate !== false && !env().FEATURE_CARDS) fail('FEATURE_DISABLED');
      if (req.method !== 'GET' && req.method !== 'HEAD') sameSite(req);
      return await work(req, await ctx.params);
    } catch (e) {
      return errorResponse(e);
    }
  };
}
/** Session cookies are SameSite as well. This also covers sibling subdomains, which SameSite does not. */
function sameSite(req: Request) {
  if (req.headers.get('origin') !== new URL(env().APP_BASE_URL).origin) fail('CROSS_SITE');
}
export async function body<T extends z.ZodType>(req: Request, schema: T, max = 20_000): Promise<z.infer<T>> {
  if (!req.headers.get('content-type')?.startsWith('application/json')) fail('BAD_REQUEST', { reason: 'json' });
  const text = await req.text();
  if (text.length > max) fail('BAD_REQUEST', { reason: 'too_large' });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail('BAD_REQUEST', { reason: 'json' });
  }
  return schema.parse(data) as z.infer<T>;
}
export const requestKey = (req: Request): string => {
  const k = idempotencyKey.safeParse(req.headers.get('idempotency-key'));
  return k.success ? k.data : fail('BAD_REQUEST', { field: 'Idempotency-Key' });
};
export const uuid = (v: string | undefined): string => (z.uuid().safeParse(v).success ? v! : fail('NOT_FOUND'));

export async function currentCustomer(): Promise<CustomerSession | null> {
  return customerSession((await cookies()).get(COOKIE.customer)?.value);
}
export async function currentStaff(): Promise<StaffSession | null> {
  return staffSession((await cookies()).get(COOKIE.staff)?.value);
}
export const needCustomer = async () => (await currentCustomer()) ?? fail('NOT_SIGNED_IN');
export const needStaff = async () => (await currentStaff()) ?? fail('NOT_SIGNED_IN');

/** Starts queued work right after the response. The scheduled runner picks up anything this misses. */
export function kickJobs() {
  after(() => runJobs(25).catch((e) => log.error('job run failed', { stage: safeError(e) })));
}
