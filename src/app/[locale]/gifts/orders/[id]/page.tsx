import { cookies } from 'next/headers';
import Link from 'next/link';
import { OrderStatus } from '@/components/order-status';
import { orderForBuyer } from '@/server/cards/gifts';
import { orNull } from '@/server/cards/queries';
import { COOKIE, currentCustomer } from '@/server/http';
import { page, plain } from '@/server/page';

export default async function OrderPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { l, t } = await page(params);
  const { id } = await params;
  const o = /^[0-9a-f-]{36}$/.test(id)
    ? await orNull(orderForBuyer(id, (await cookies()).get(COOKIE.buyer)?.value, await currentCustomer()))
    : null;
  if (o) return <OrderStatus l={l} first={plain(o)} />;
  return (
    <div className="narrow stack">
      <h1>{t.order.notFound}</h1>
      <p>{t.order.notFoundHelp}</p>
      <Link className="btn" href={`/${l}/login?next=/${l}/gifts/orders/${encodeURIComponent(id)}`}>
        {t.nav.signIn}
      </Link>
    </div>
  );
}
