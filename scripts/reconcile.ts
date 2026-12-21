import { closePool } from '@/server/db';
import { health, reconcile } from '@/server/cards/health';

/** Report only. Nothing is changed. Exits 1 when something needs attention. */
const found = await reconcile();
const h = await health();
console.log(JSON.stringify({ health: h, findings: found }, null, 2));
process.exitCode = found.length || !h.ok ? 1 : 0;
await closePool();
