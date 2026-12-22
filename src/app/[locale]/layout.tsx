import Link from 'next/link';
import { MainNav, SignOut } from '@/components/session';
import { TestInboxLink } from '@/components/test-help';
import { bookingUrl, env } from '@/config/env';
import { currentCustomer, currentStaff } from '@/server/http';
import { page } from '@/server/page';

export const dynamic = 'force-dynamic';

export default async function Layout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { l, t } = await page(params);
  const [customer, staff] = [await currentCustomer(), await currentStaff()];
  return (
    <>
      <a className="skip" href="#main">
        {t.nav.skip}
      </a>
      {env().APP_ENV !== 'production' && (
        <div className="testbar">
          {t.test}
          <TestInboxLink t={t} />
        </div>
      )}
      <header className="top">
        <div className="top-in">
          <Link className="brand" href={`/${l}/cards`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- a small static vector needs no optimiser */}
            <img src="/brand/logo-white.svg" alt="ProBaller Arena" />
          </Link>
          <MainNav
            label={t.nav.menu}
            links={[
              { href: `/${l}/cards`, label: t.nav.cards },
              ...(env().FEATURE_GIFT_SALES ? [{ href: `/${l}/gifts`, label: t.nav.gifts }] : []),
              ...(staff ? [{ href: `/${l}/admin/cards`, label: t.admin.title }] : []),
            ]}
          >
            <a href={bookingUrl(l)}>{t.nav.book}</a>
          </MainNav>
          {customer && <SignOut kind="customer" label={t.nav.signOut} to={`/${l}/login`} />}
        </div>
      </header>
      <main id="main">{children}</main>
    </>
  );
}
