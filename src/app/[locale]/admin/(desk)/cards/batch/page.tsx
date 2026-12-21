import { BatchForm } from '@/components/batch-form';
import { env } from '@/config/env';
import { desk } from '@/server/desk';
import { page } from '@/server/page';

export default async function Batch({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  const { allowed } = await desk(l, 'cards.batch');
  if (!allowed) return <p>{t.admin.noAccess}</p>;
  if (!env().FEATURE_BATCH_ISSUE) return <p>{t.batch.off}</p>;
  return (
    <div className="stack-lg">
      <div className="stack">
        <h1>{t.batch.title}</h1>
        <p className="muted">{t.batch.intro}</p>
      </div>
      <BatchForm l={l} max={env().BATCH_MAX_ROWS} />
    </div>
  );
}
