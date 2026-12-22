import { notFound } from 'next/navigation';
import { CardAdmin, Reverse } from '@/components/card-admin';
import { PassCard } from '@/components/pass';
import { Notice, Status } from '@/components/ui';
import { formatDate, formatDateTime, formatEuros, formatLastDay } from '@/i18n/format';
import { localDate } from '@/lib/time';
import { cardForStaff, orNull } from '@/server/cards/queries';
import { desk } from '@/server/desk';
import { page } from '@/server/page';

export default async function CardDetail({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { l, t } = await page(params);
  const { id } = await params;
  const { s, allowed } = await desk(l, 'cards.view');
  if (!allowed) return <p>{t.admin.noAccess}</p>;
  const c = /^[0-9a-f-]{36}$/.test(id) ? await orNull(cardForStaff(s, id)) : null;
  if (!c) notFound();
  const d = t.detail;
  const can = (p: Parameters<typeof s.permissions.has>[0]) => s.permissions.has(p);
  const signed = (n: number, unit: string) => {
    const v = unit === 'visit' ? String(Math.abs(n)) : formatEuros(Math.abs(n), l);
    return n > 0 ? `+${v}` : n < 0 ? `−${v}` : '0';
  };
  const plainValue = (n: number, unit: string) => (unit === 'visit' ? String(n) : formatEuros(n, l));
  const label = <T extends object>(map: T, key: string) => (map as Record<string, string>)[key] ?? key;
  const periodEnd = c.next?.endsAt ?? c.validUntil;
  const now = new Date();
  const start = localDate(periodEnd && periodEnd > now ? periodEnd : now);
  const failed =
    c.deliveries.some((x) => x.state === 'failed') || c.wallets.some((w) => w.sync_state === 'failed' && !w.retired);
  return (
    <div className="two">
      <div className="stack">
        <h1 className="person">{c.holder?.name ?? c.number}</h1>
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
          off={c.status === 'void'}
        />
        <dl className="dl panel">
          <dt>{t.admin.status}</dt>
          <dd>
            <Status value={c.status} t={t} />
          </dd>
          <dt>{t.login.email}</dt>
          <dd>{c.holder?.email ?? '–'}</dd>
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
          <dt>{t.issue.basis}</dt>
          <dd>{d.origins[c.origin]}</dd>
          <dt>{d.created}</dt>
          <dd className="num">{formatDateTime(c.createdAt, l)}</dd>
        </dl>
        <CardAdmin
          l={l}
          id={c.id}
          type={c.type}
          status={c.status}
          claimed={c.claimed}
          startDate={start}
          canRetry={failed}
          holds={c.holds.map((h) => ({ id: h.id, kind: h.kind }))}
          can={{
            suspend: can('cards.suspend'),
            refund: can('cards.refund'),
            replace: can('cards.replace'),
            resend: can('cards.resend'),
            renew: can('cards.renew'),
            free: can('cards.complimentary'),
            adjust: can('cards.adjust'),
          }}
        />
      </div>
      <div className="stack-lg">
        {c.holds.length > 0 && (
          <Notice kind="warn">
            <strong>{d.holds}</strong>
            <ul>
              {c.holds.map((h) => (
                <li key={h.id}>
                  {d.holdKinds[h.kind]}: {h.reason} <span className="small num">({formatDateTime(h.at, l)})</span>
                </li>
              ))}
            </ul>
          </Notice>
        )}
        <section className="stack">
          <h2>{d.history}</h2>
          <ul className="panel list">
            {c.operations.map((o) => (
              <li key={o.id}>
                <div className="row between">
                  <span>
                    <strong>{label(t.kinds, o.kind)}</strong>
                    {o.reversed && <span className="muted"> ({d.reversed.toLowerCase()})</span>}
                  </span>
                  <span className="num" style={{ textAlign: 'right' }}>
                    {o.delta !== 0 && <strong>{signed(o.delta, o.unit)}</strong>}
                    <span className="small muted"> = {plainValue(o.balance_after, o.unit)}</span>
                  </span>
                </div>
                <p className="small muted num">
                  {formatDateTime(o.created_at, l)} · {o.receipt}
                  {(o.booking_ref ?? o.sale_reference) && ` · ${o.booking_ref ?? o.sale_reference}`} ·{' '}
                  {o.staff_name ?? d.system}
                </p>
                {o.reason && <p className="small">{o.reason}</p>}
                {can('cards.reverse') &&
                  !o.reversed &&
                  ['visit', 'check_in', 'gift'].includes(o.kind) &&
                  c.status !== 'void' && <Reverse l={l} id={o.id} />}
              </li>
            ))}
          </ul>
        </section>
        <section className="stack">
          <h2>{d.deliveries}</h2>
          <ul className="panel list">
            {c.deliveries.map((x) => (
              <li key={x.id} className="row between">
                <span>
                  {label(d.deliveryKinds, x.kind)}
                  <br />
                  <span className="small muted num">{formatDateTime(x.sent_at ?? x.scheduled_at, l)}</span>
                </span>
                <span className={`status ${x.state === 'failed' ? 'failed' : ''}`}>{label(d.states, x.state)}</span>
              </li>
            ))}
            {!c.deliveries.length && <li className="muted">{t.common.none}</li>}
          </ul>
        </section>
        <section className="stack">
          <h2>{d.wallets}</h2>
          <ul className="panel list">
            {c.wallets.map((w, i) => (
              <li key={i} className="row between">
                <span>
                  {w.provider === 'apple' ? 'Apple Wallet' : 'Google Wallet'}
                  {w.provider === 'apple' && (
                    <span className="small muted num">
                      {' '}
                      · {Number(w.devices)} {d.devices}
                    </span>
                  )}
                </span>
                <span className={`status ${w.sync_state === 'failed' && !w.retired ? 'failed' : ''}`}>
                  {w.retired ? d.states.retired : label(d.states, w.sync_state)}
                </span>
              </li>
            ))}
            {!c.wallets.length && <li className="muted">{t.common.none}</li>}
          </ul>
        </section>
        <details>
          <summary>{d.audit}</summary>
          <ul className="panel list">
            {c.audit.map((a) => (
              <li key={a.id}>
                {label(d.actions, a.action)}
                <p className="small muted num">
                  {formatDateTime(a.created_at, l)} ·{' '}
                  {a.actor === 'system' ? d.system : a.actor === 'customer' ? t.admin.holder : a.actor}
                </p>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
