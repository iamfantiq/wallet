import type { NextRequest } from 'next/server';
import { env } from '@/config/env';
import { log, safeError } from '@/lib/log';

/**
 * Wrapper for the paths Wallet calls. They are not browser routes: no cookies, no origin check, and
 * authentication is the per-pass token. They keep answering when issuing is off, for passes already out.
 */
export function walletRoute(work: (req: NextRequest, params: Record<string, string>) => Promise<Response>) {
  return async (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => {
    let res: Response;
    try {
      if (!env().FEATURE_APPLE_WALLET) return new Response(null, { status: 503 });
      res = await work(req, await ctx.params);
    } catch (e) {
      log.error('apple wallet request failed', { stage: safeError(e) });
      res = new Response(null, { status: 500 });
    }
    res.headers.set('Cache-Control', 'private, no-store');
    return res;
  };
}
