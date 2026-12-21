import { IssueWizard } from '@/components/issue-wizard';
import { env } from '@/config/env';
import { localDate } from '@/lib/time';
import { issueOptions } from '@/server/cards/queries';
import { desk } from '@/server/desk';
import { page, plain } from '@/server/page';

export default async function Issue({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  const { s, allowed } = await desk(l, 'cards.issue');
  if (!allowed) return <p>{t.admin.noAccess}</p>;
  if (!env().FEATURE_DESK_ISSUE) return <p>{t.issue.off}</p>;
  const { products } = await issueOptions(s, '');
  return (
    <div className="stack-lg">
      <h1>{t.issue.title}</h1>
      <IssueWizard
        l={l}
        products={plain(products)}
        today={localDate(new Date())}
        allowFree={s.permissions.has('cards.complimentary')}
      />
    </div>
  );
}
