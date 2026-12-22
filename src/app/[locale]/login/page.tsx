import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/session';
import { TestLoginHelp } from '@/components/test-help';
import { currentCustomer } from '@/server/http';
import { page } from '@/server/page';

export default async function Login({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ next?: string }>;
}) {
  const { l, t } = await page(params);
  const { next } = await searchParams;
  // Only paths inside this module. Anything else could send people to another site.
  const to = next && /^\/(lv|en)\/(cards|gifts)(\/[\w-]*)*$/.test(next) ? next : `/${l}/cards`;
  if (await currentCustomer()) redirect(to);
  return (
    <div className="narrow stack">
      <h1>{t.login.title}</h1>
      <TestLoginHelp t={t} emails={['anna@example.test', 'janis@example.test']} />
      <div className="panel">
        <LoginForm l={l} kind="customer" next={to} />
      </div>
    </div>
  );
}
