import { redirect } from 'next/navigation';
import { NavLinks, SignOut } from '@/components/session';
import { env } from '@/config/env';
import { currentStaff } from '@/server/http';
import { page } from '@/server/page';

export default async function Desk({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { l, t } = await page(params);
  const s = await currentStaff();
  if (!s) redirect(`/${l}/admin/login`);
  const n = t.admin.nav;
  const links = [
    { href: `/${l}/admin/scan`, label: n.scan, on: true },
    { href: `/${l}/admin/cards`, label: n.cards, on: true, exact: true },
    {
      href: `/${l}/admin/cards/issue`,
      label: n.issue,
      on: s.permissions.has('cards.issue') && env().FEATURE_DESK_ISSUE,
    },
    {
      href: `/${l}/admin/cards/batch`,
      label: n.batch,
      on: s.permissions.has('cards.batch') && env().FEATURE_BATCH_ISSUE,
    },
    { href: `/${l}/admin/reports`, label: n.reports, on: s.permissions.has('cards.reports') },
  ];
  return (
    <>
      <nav className="tabs" aria-label={t.admin.title}>
        <NavLinks links={links.filter((x) => x.on).map(({ href, label, exact }) => ({ href, label, exact }))} />
        <span className="who small">
          {s.name}
          <SignOut kind="staff" label={t.nav.signOut} to={`/${l}/admin/login`} />
        </span>
      </nav>
      {children}
    </>
  );
}
