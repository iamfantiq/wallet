import { fill } from '@/i18n';
import { formatEuros } from '@/i18n/format';
import { health } from '@/server/cards/health';
import { reports, type GiftTotals } from '@/server/cards/queries';
import { desk } from '@/server/desk';
import { page } from '@/server/page';

export default async function Reports({ params }: { params: Promise<{ locale: string }> }) {
  const { l, t } = await page(params);
  const { s, allowed } = await desk(l, 'cards.reports');
  if (!allowed) return <p>{t.admin.noAccess}</p>;
  const [r, h] = [await reports(s), await health()];
  const x = t.reports;
  const lines: (keyof GiftTotals)[] = [
    'issued',
    'redeemed',
    'reversed',
    'adjusted',
    'voided',
    'outstanding',
    'unclaimed',
    'suspended',
    'disputed',
  ];
  const problem = h.gave_up || h.rejected_payment_events || h.failed_wallet_updates;
  return (
    <div className="stack-lg">
      <h1>{x.title}</h1>
      <section className="stack">
        <h2>{x.gifts}</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th />
                <th className="r">{x.paid}</th>
                <th className="r">{x.promotional}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((k) => {
                const part = k === 'unclaimed' || k === 'suspended' || k === 'disputed';
                return (
                  <tr key={k}>
                    <td
                      className={part ? 'muted' : ''}
                      style={part ? { paddingLeft: 28 } : { fontWeight: k === 'outstanding' ? 700 : 400 }}
                    >
                      {x[k]}
                    </td>
                    <td className="r">{formatEuros(r.paid[k], l)}</td>
                    <td className="r">{formatEuros(r.promotional[k], l)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="stack">
        <h2>{x.visits}</h2>
        <dl className="dl panel">
          <dt>{x.used}</dt>
          <dd className="num">{r.visits.used}</dd>
          <dt>{x.restored}</dt>
          <dd className="num">{r.visits.restored}</dd>
          <dt>{x.checkIns}</dt>
          <dd className="num">{r.visits.check_ins}</dd>
        </dl>
      </section>
      <section className="stack">
        <h2>{x.review}</h2>
        {r.payments.length ? (
          <ul className="panel list">
            {r.payments.map((p, i) => (
              <li key={i} className="row between">
                <span className="small num" style={{ overflowWrap: 'anywhere' }}>
                  {p.order_id}
                  <br />
                  {p.note ?? (p.disputed ? t.detail.holdKinds.dispute : t.detail.holdKinds.refund_review)}
                </span>
                <strong className="num">
                  {formatEuros(p.amount_cents, l)}
                  {p.refunded_cents > 0 && ` (−${formatEuros(p.refunded_cents, l)})`}
                </strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{x.noReview}</p>
        )}
      </section>
      <section className="stack">
        <h2>{x.health}</h2>
        <div className="panel stack">
          <p className={`status ${h.ok && !problem ? 'active' : 'failed'}`}>{h.ok && !problem ? x.ok : x.attention}</p>
          <dl className="dl">
            <dt>{x.due}</dt>
            <dd className="num">{h.due}</dd>
            <dt>{x.gaveUp}</dt>
            <dd className="num">{h.gave_up}</dd>
            <dt>Apple Wallet</dt>
            <dd>
              {h.signing === 'off'
                ? x.noCert
                : h.signing === 'broken'
                  ? x.brokenCert
                  : fill(x.cert, { n: h.certificateDaysLeft ?? 0 })}
              {h.signing === 'test' && ` (${x.testCert})`}
            </dd>
          </dl>
        </div>
      </section>
      {s.permissions.has('cards.export') && (
        <div>
          <a className="btn" href="/api/admin/reports/export" download>
            {x.export}
          </a>
        </div>
      )}
    </div>
  );
}
