import { Scanner } from '@/components/scanner';
import { desk } from '@/server/desk';
import { page } from '@/server/page';

export default async function Scan({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  const { allowed } = await desk(l, 'cards.redeem');
  return allowed ? <Scanner l={l} /> : <p>{t.admin.noAccess}</p>;
}
