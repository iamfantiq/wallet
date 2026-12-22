import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { OwnerCode, QrView, ReportLost, WalletButtons } from '@/components/card-actions';
import { PassCard } from '@/components/pass';
import { Notice, Status } from '@/components/ui';
import { bookingUrl, env } from '@/config/env';
import { formatDate, formatDateTime, formatEuros, formatLastDay } from '@/i18n/format';
import { myCard, orNull } from '@/server/cards/queries';
import { currentCustomer } from '@/server/http';
import { page } from '@/server/page';

const badge = (name: string) => (existsSync(join(process.cwd(), 'public/badges', name)) ? `/badges/${name}` : null);

export default async function CardPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ wallet?: string }>;
}) {
  const { l, t } = await page(params);
  const { id } = await params;
  const s = await currentCustomer();
  if (!s) redirect(`/${l}/login?next=/${l}/cards/${encodeURIComponent(id)}`);
  const c = /^[0-9a-f-]{36}$/.test(id) ? await orNull(myCard(s, id)) : null;
  if (!c) notFound();
  const ua = (await headers()).get('user-agent') ?? '';
  const device = /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : 'desktop';
  const usable = c.status === 'active' || c.status === 'exhausted' || c.status === 'not_started';
  const amount = (n: number, unit: string) => {
    const v = unit === 'visit' ? String(Math.abs(n)) : formatEuros(Math.abs(n), l);
    return n > 0 ? `+${v}` : n < 0 ? `−${v}` : '0';
  };
  return (
    <div className="two">
      <div className="stack">
        <h1 className="sr">{c.product.name[l]}</h1>
        <PassCard
          t={t}
          l={l}
          theme={c.product.theme}
          plan={c.product.name[l]}
          unit={c.unit}
          left={c.left}
          total={c.total}
          holder={c.ownerName}
          number={c.memberNumber ?? c.number}
          validUntil={c.validUntil}
          off={!usable && c.status !== 'frozen'}
        />
        {c.status === 'frozen' && <Notice kind="warn">{c.reportedLost ? t.card.lostDone : t.card.frozenHelp}</Notice>}
        {usable && <QrView l={l} id={c.id} />}
        {usable && (
          <WalletButtons
            l={l}
            id={c.id}
            device={device}
            apple={env().FEATURE_APPLE_WALLET}
            google={env().FEATURE_GOOGLE_WALLET}
            testSigned={env().APPLE_SIGNING_MODE === 'test'}
            badges={{ apple: badge(`apple-${l}.svg`), google: badge(`google-${l}.svg`) }}
            failed={(await searchParams).wallet === 'failed'}
          />
        )}
        <a className="btn go wide" href={bookingUrl(l)}>
          {t.nav.book}
        </a>
      </div>
      <div className="stack-lg">
        <section className="panel">
          <dl className="dl">
            <dt>{t.admin.status}</dt>
            <dd>
              <Status value={c.status} t={t} />
            </dd>
            {c.product.courts && (
              <>
                <dt>{t.cards.covers}</dt>
                <dd>
                  {c.total} × {c.product.minutes} min, {c.product.courts.join(' / ')} {t.cards.court}
                </dd>
              </>
            )}
            <dt>{t.cards.validThrough}</dt>
            <dd className="num">{c.validUntil ? formatLastDay(c.validUntil, l) : t.cards.noExpiry}</dd>
            {c.next && (
              <>
                <dt>{t.cards.nextPeriod}</dt>
                <dd className="num">
                  {formatDate(c.next.startsAt, l)} – {formatLastDay(c.next.endsAt, l)}
                </dd>
              </>
            )}
            <dt>{t.cards.cardNumber}</dt>
            <dd className="num">{c.number}</dd>
          </dl>
        </section>
        {usable && c.type === 'gift' && <OwnerCode l={l} id={c.id} />}
        <section className="stack">
          <h2>{t.card.history}</h2>
          {c.activity.length ? (
            <ul className="panel list">
              {c.activity.map((o) => (
                <li key={o.receipt} className="row between">
                  <span>
                    <strong>{t.kinds[o.kind as keyof typeof t.kinds]}</strong>
                    <br />
                    <span className="small muted num">
                      {formatDateTime(o.at, l)} · {o.reference ?? o.receipt}
                    </span>
                  </span>
                  <strong className="num">{o.delta !== 0 && amount(o.delta, o.unit)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t.card.noHistory}</p>
          )}
        </section>
        {usable && c.type === 'membership' && <OwnerCode l={l} id={c.id} />}
        {usable && <ReportLost l={l} id={c.id} />}
        <p>
          <a href={env().SUPPORT_URL}>{t.card.help}</a>
        </p>
      </div>
    </div>
  );
}
