import { APPLE_MIME } from '@/server/providers/apple/pass';
import { latestPass } from '@/server/providers/apple/service';
import { walletRoute } from '@/server/providers/apple/http';

export const GET = walletRoute(async (req, p) => {
  const r = await latestPass({
    passType: p.passType!,
    serial: p.serial!,
    auth: req.headers.get('authorization'),
    modifiedSince: req.headers.get('if-modified-since'),
  });
  if (r.status === 401) return new Response(null, { status: 401 });
  const headers = { 'Last-Modified': r.lastModified };
  return r.status === 304
    ? new Response(null, { status: 304, headers })
    : new Response(new Uint8Array(r.body), { headers: { ...headers, 'Content-Type': APPLE_MIME } });
});
