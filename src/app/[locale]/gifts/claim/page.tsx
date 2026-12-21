import { ClaimFlow } from '@/components/claim-flow';
import { currentCustomer } from '@/server/http';
import { page } from '@/server/page';

export default async function Claim({ params }: { params: Promise<{ locale: string }> }) {
  const { l } = await page(params);
  const email = (await currentCustomer())?.email ?? null;
  // A new account starts the page afresh, so an old "wrong account" message cannot linger.
  return <ClaimFlow key={email ?? ''} l={l} email={email} />;
}
