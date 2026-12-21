import { notFound } from 'next/navigation';
import { env, isLocal } from '@/config/env';
import { orNull } from '@/server/cards/queries';
import { simulatedCheckout } from '@/server/providers/payments/simulated';
import { SimulatedCheckout } from './simulator';

export const dynamic = 'force-dynamic';
export default async function DevCheckout({ params }: { params: Promise<{ id: string }> }) {
  if (!isLocal() || env().PAYMENTS_PROVIDER !== 'simulated') notFound();
  const s = await orNull(simulatedCheckout((await params).id));
  if (!s) notFound();
  return (
    <main className="narrow stack">
      <h1>Simulated checkout</h1>
      <p>No money moves here. The buttons send the event a payment provider would send.</p>
      <p className="num">
        <strong>€{(s.amount_cents / 100).toFixed(2)}</strong> · {s.state}
      </p>
      <SimulatedCheckout id={s.id} success={s.success_url} cancel={s.cancel_url} paid={s.state === 'paid'} />
    </main>
  );
}
