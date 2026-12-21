import { timingSafeEqual } from 'node:crypto';
import { env } from '@/config/env';
import { digest } from '@/lib/crypto';

export function isRunner(req: Request): boolean {
  const secret = env().JOB_RUNNER_SECRET;
  if (!secret) return false;
  return timingSafeEqual(digest(req.headers.get('authorization') ?? ''), digest(`Bearer ${secret}`));
}
