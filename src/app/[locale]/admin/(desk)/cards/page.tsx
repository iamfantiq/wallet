import Link from 'next/link';
import { Status } from '@/components/ui';
import { fill } from '@/i18n';
import { formatLastDay, formatLeft } from '@/i18n/format';
import { listCards, listInput } from '@/server/cards/queries';
import { desk } from '@/server/desk';
import { page } from '@/server/page';

const STATUSES = ['active', 'unclaimed', 'frozen', 'expired', 'exhausted', 'not_started', 'void'] as const;

export default async function Cards({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { l, t } = await page(params);
  const { s, allowed } = await desk(l, 'cards.view');
  if (!allowed) return <p>{t.admin.noAccess}</p>;
  const raw = Object.fromEntries(Object.entries(await searchParams).filter(([, v]) => typeof v === 'string' && v));
  const parsed = listInput.safeParse(raw);
  const f = parsed.success ? parsed.data : listInput.parse({});
  const r = await listCards(s, f);
  const link = (n: number) => `?${new URLSearchParams({ ...(raw as Record<string, string>), page: String(n) })}`;
  return (
    <div className="stack-lg">
      <h1>{t.admin.title}</h1>
      <form className="filters">
        <div className="field">
          <label htmlFor="q">{t.admin.search}</label>
          <input id="q" name="q" type="search" defaultValue={f.q} maxLength={100} />
        </div>
        <div className="field">
          <label htmlFor="type">{t.admin.type}</label>
          <select id="type" name="type" defaultValue={f.type ?? ''}>
            <option value="">{t.admin.all}</option>
            <option value="membership">{t.admin.membership}</option>
            <option value="gift">{t.admin.gift}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="status">{t.admin.status}</label>
          <select id="status" name="status" defaultValue={f.status ?? ''}>
            <option value="">{t.admin.all}</option>
            {STATUSES.map((x) => (
              <option key={x} value={x}>
                {t.status[x]}
              </option>
            ))}
          </select>
        </div>
        <button className="btn primary">{t.admin.find}</button>
      </form>
      {r.items.length ? (
        <div className="tablewrap">
          <table className="cards-table">
            <thead>
              <tr>
                <th>{t.admin.holder}</th>
                <th>{t.cards.cardNumber}</th>
                <th>{t.admin.type}</th>
                <th>{t.admin.status}</th>
                <th className="r">{t.admin.left}</th>
                <th className="r">{t.admin.valid}</th>
              </tr>
            </thead>
            <tbody>
              {r.items.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/${l}/admin/cards/${c.id}`}>
                      <strong>{c.holder?.name ?? '–'}</strong>
                    </Link>
                    <div className="small muted">{c.holder?.email}</div>
                  </td>
                  <td className="num nowrap">{c.number}</td>
                  <td>{c.type === 'gift' ? t.admin.gift : c.product.name[l]}</td>
                  <td>
                    <Status value={c.status} t={t} />
                  </td>
                  <td className="r">
                    {formatLeft(c.left, c.unit, l)} / {formatLeft(c.total, c.unit, l)}
                  </td>
                  <td className="r">{c.validUntil ? formatLastDay(c.validUntil, l) : t.cards.noExpiry}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel stack">
          <h2>{t.admin.empty}</h2>
          <p className="muted">{t.admin.emptyHelp}</p>
          <div>
            <Link className="btn" href={`/${l}/admin/cards`}>
              {t.admin.clear}
            </Link>
          </div>
        </div>
      )}
      {(f.page > 1 || r.more) && (
        <nav className="row between" aria-label={fill(t.admin.page, { n: f.page })}>
          {f.page > 1 ? (
            <Link className="btn" href={link(f.page - 1)}>
              {t.common.previous}
            </Link>
          ) : (
            <span />
          )}
          <span className="num">{fill(t.admin.page, { n: f.page })}</span>
          {r.more ? (
            <Link className="btn" href={link(f.page + 1)}>
              {t.common.more}
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
