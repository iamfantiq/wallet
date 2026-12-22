import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/session';
import { TestLoginHelp } from '@/components/test-help';
import { currentStaff } from '@/server/http';
import { page } from '@/server/page';

export default async function StaffLogin({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  if (await currentStaff()) redirect(`/${l}/admin/scan`);
  return (
    <div className="narrow stack">
      <h1>{t.login.staffTitle}</h1>
      <TestLoginHelp t={t} emails={['manager@example.test', 'reception@example.test']} />
      <div className="panel">
        <LoginForm l={l} kind="staff" next={`/${l}/admin/scan`} />
      </div>
    </div>
  );
}
