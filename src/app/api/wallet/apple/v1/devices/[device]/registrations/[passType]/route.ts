import { updatedSerials } from '@/server/providers/apple/service';
import { walletRoute } from '@/server/providers/apple/http';

export const GET = walletRoute(async (req, p) => {
  const r = await updatedSerials({
    device: p.device!,
    passType: p.passType!,
    since: req.nextUrl.searchParams.get('passesUpdatedSince'),
  });
  return r ? Response.json(r) : new Response(null, { status: 204 });
});
