import type { NextRequest } from 'next/server';
import { health } from '@/server/cards/health';
import { json } from '@/server/http';
import { isRunner } from '@/server/runner-auth';

export async function GET(req: NextRequest) {
  if (!isRunner(req)) return json({ error: 'NOT_SIGNED_IN' }, 401);
  const h = await health();
  return json(h, h.ok ? 200 : 503);
}
