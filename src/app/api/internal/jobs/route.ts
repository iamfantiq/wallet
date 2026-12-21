import type { NextRequest } from 'next/server';
import { isRunner } from '@/server/runner-auth';
import { runJobs } from '@/server/jobs';
import { json } from '@/server/http';

/** For a scheduler. GET is accepted because some schedulers can only send GET. */
async function run(req: NextRequest) {
  return isRunner(req) ? json(await runJobs()) : json({ error: 'NOT_SIGNED_IN' }, 401);
}
export { run as GET, run as POST };
