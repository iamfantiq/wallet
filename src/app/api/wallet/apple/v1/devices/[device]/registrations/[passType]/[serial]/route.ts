import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { registerDevice, unregisterDevice } from '@/server/providers/apple/service';
import { walletRoute } from '@/server/providers/apple/http';

const token = z.object({ pushToken: z.string().regex(/^[0-9a-fA-F]{32,200}$/) });
export const POST = walletRoute(async (req: NextRequest, p) => {
  const b = token.safeParse(await req.json().catch(() => null));
  if (!b.success) return new Response(null, { status: 400 });
  const status = await registerDevice({
    device: p.device!,
    passType: p.passType!,
    serial: p.serial!,
    auth: req.headers.get('authorization'),
    pushToken: b.data.pushToken,
  });
  return new Response(null, { status });
});
export const DELETE = walletRoute(
  async (req, p) =>
    new Response(null, {
      status: await unregisterDevice({
        device: p.device!,
        passType: p.passType!,
        serial: p.serial!,
        auth: req.headers.get('authorization'),
      }),
    }),
);
