import QRCode from 'qrcode';
import { fail } from '@/lib/errors';
import { qrPayload } from '@/server/cards/credentials';
import { ownedCard } from '@/server/cards/queries';
import { transaction } from '@/server/db';
import { needCustomer, PRIVATE_HEADERS, route, uuid } from '@/server/http';

/** Requested only when the owner opens the code, and never cached. */
export const GET = route(async (_req, p) => {
  const s = await needCustomer();
  const c = await transaction((tx) => ownedCard(tx, s, uuid(p.id)));
  if (c.row.state !== 'active' || !c.credential) fail('VOID');
  const svg = await QRCode.toString(qrPayload(c.credential!), { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
  return new Response(svg, { headers: { ...PRIVATE_HEADERS, 'Content-Type': 'image/svg+xml' } });
});
