import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PassCard } from '@/components/pass';
import { Status } from '@/components/ui';
import { env } from '@/config/env';
import { formatDate, formatDateTime } from '@/i18n/format';
import { myCards } from '@/server/cards/queries';
import { currentCustomer } from '@/server/http';
import { page } from '@/server/page';

export default async function MyCards({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  const s = await currentCustomer();
  if (!s) redirect(`/${l}/login`);
  const cards = await myCards(s);
  const isCurrent = (c: (typeof cards)[number]) => ['active', 'frozen', 'not_started'].includes(c.status) || !!c.next;
  const groups = [
    [t.cards.active, cards.filter(isCurrent)],
    [t.cards.previous, cards.filter((c) => !isCurrent(c))],
  ] as const;
  return (
    <div className="stack-lg">
      <h1>{t.cards.title}</h1>
      {!cards.length && (
        <div className="panel stack">
          <h2>{t.cards.empty}</h2>
          <p className="muted">{t.cards.emptyHelp}</p>
          {env().FEATURE_GIFT_SALES && (
            <div>
              <Link className="btn" href={`/${l}/gifts`}>
                {t.cards.buyGift}
              </Link>
            </div>
          )}
        </div>
      )}
      {groups.map(
        ([title, list]) =>
          list.length > 0 && (
            <section className="stack" key={title}>
              <h2>{title}</h2>
              <ul className="grid-cards">
                {list.map((c) => (
                  <li key={c.id} className="stack">
                    <Link href={`/${l}/cards/${c.id}`} aria-label={`${t.cards.open}: ${c.product.name[l]} ${c.number}`}>
                      <PassCard
                        t={t}
                        l={l}
                        theme={c.product.theme}
                        plan={c.product.name[l]}
                        unit={c.unit}
                        left={c.left}
                        total={c.total}
                        holder={c.memberNumber ?? undefined}
                        number={c.number}
                        validUntil={c.validUntil}
                        off={!isCurrent(c)}
                      />
                    </Link>
                    <div className="row between small">
                      <Status value={c.status} t={t} />
                      {c.status === 'not_started' && c.validFrom ? (
                        <span className="muted">
                          {t.cards.starts} {formatDate(c.validFrom, l)}
                        </span>
                      ) : (
                        c.lastActivity && (
                          <span className="muted">
                            {t.cards.lastActivity}: {formatDateTime(c.lastActivity, l)}
                          </span>
                        )
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
    </div>
  );
}
