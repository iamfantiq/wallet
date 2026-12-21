import { acceptDeviceLog } from '@/server/providers/apple/service';
import { walletRoute } from '@/server/providers/apple/http';

export const POST = walletRoute(async (req) => {
  const text = (await req.text()).slice(0, 20_000);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {}
  acceptDeviceLog(body);
  return new Response(null, { status: 200 });
});
