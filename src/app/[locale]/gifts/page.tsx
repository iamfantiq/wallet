import { GiftForm } from '@/components/gift-form';
import { env } from '@/config/env';
import { localDate } from '@/lib/time';
import { currentCustomer } from '@/server/http';
import { page } from '@/server/page';

export default async function Gifts({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ cancelled?: string }>;
}) {
  const { l, t } = await page(params);
  const e = env();
  if (!e.FEATURE_GIFT_SALES)
    return (
      <div className="narrow stack">
        <h1>{t.gifts.closed}</h1>
        <p>{t.gifts.closedHelp}</p>
      </div>
    );
  return (
    <div className="stack-lg">
      <div className="stack">
        <h1>{t.gifts.title}</h1>
        <p className="muted">{t.gifts.intro}</p>
      </div>
      <GiftForm
        l={l}
        email={(await currentCustomer())?.email}
        cancelled={!!(await searchParams).cancelled}
        rules={{
          presets: e.GIFT_PRESETS_CENTS,
          min: e.GIFT_MIN_CENTS,
          max: e.GIFT_MAX_CENTS,
          step: e.GIFT_STEP_CENTS,
          canSchedule: e.FEATURE_SCHEDULED_EMAIL,
          termsVersion: e.GIFT_TERMS_VERSION!,
          termsUrl: e.GIFT_TERMS_URL!,
          today: localDate(new Date()),
        }}
      />
    </div>
  );
}
