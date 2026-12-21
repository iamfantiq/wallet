import { closePool } from '@/server/db';
import { runJobs } from '@/server/jobs';
import { log, safeError } from '@/lib/log';

/** Long-running queue worker. Hosts without processes can call POST /api/internal/jobs every minute instead. */
let stop = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => (stop = true));
log.info('worker started');
while (!stop) {
  await runJobs().catch((e) => log.error('job run failed', { stage: safeError(e) }));
  if (process.argv.includes('--once')) break;
  await new Promise((r) => setTimeout(r, 3000));
}
await closePool();
