'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { orderForBuyer } from '@/server/cards/gifts';
import type { Plain } from '@/server/page';
import { dictionary, type Lang } from '@/i18n';
import { formatDateTime, formatEuros } from '@/i18n/format';
import { api } from './client';
import { forgetGiftDraft } from './gift-form';
import { PassCard } from './pass';
import { Notice } from './ui';

export type Order = Plain<Awaited<ReturnType<typeof orderForBuyer>>>;
/** Only what the server confirmed. Coming back from checkout is not proof of payment. */
export function OrderStatus({ l, first }: { l: Lang; first: Order }) {
  const t = dictionary(l);
  const o = t.order;
  const [order, setOrder] = useState(first);
  const [tries, setTries] = useState(0);
  const waiting =
    order.state === 'pending' || (order.state === 'paid' && order.delivery === 'scheduled' && !order.deliverAt);
  useEffect(() => {
    if (order.state === 'paid') forgetGiftDraft();
  }, [order.state]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(
      async () => {
        const r = await api<Order>(`/gifts/orders/${order.id}`);
        if (r.ok) setOrder(r.data);
        setTries((n) => n + 1);
      },
      tries < 20 ? 2000 : 15_000,
    );
    return () => clearTimeout(timer);
  }, [waiting, tries, order.id]);

  const [heading, help] = {
    pending: [o.pending, o.pendingHelp],
    paid: [o.paid, o.receipt],
    failed: [o.failed, o.failedHelp],
    expired: [o.expired, o.failedHelp],
    refunded: [o.refunded, o.refundedHelp],
    review: [o.review, o.reviewHelp],
  }[order.state];
  const delivery =
    order.delivery === 'claimed'
      ? o.claimed
      : order.delivery === 'sent'
        ? `${o.sent}${order.sentAt ? `, ${formatDateTime(order.sentAt, l)}` : ''}`
        : order.delivery === 'failed'
          ? o.problem
          : order.deliverAt
            ? `${o.scheduled} ${formatDateTime(order.deliverAt, l)}`
            : t.common.loading;
  return (
    <div className="two">
      <PassCard
        t={t}
        l={l}
        theme={order.design}
        plan={t.admin.gift}
        unit="eur_cent"
        left={order.amountCents}
        total={order.amountCents}
        holder={order.recipientName}
        number={order.giftNumber ?? undefined}
        off={order.state !== 'paid'}
      />
      <div className="stack">
        {order.simulated && <Notice>{o.simulated}</Notice>}
        <div role="status" className="stack">
          <h1>{heading}</h1>
          <p>{help}</p>
        </div>
        <dl className="dl panel">
          <dt>{o.to}</dt>
          <dd>
            {order.recipientName}
            <br />
            <span className="muted">{order.recipientEmail}</span>
          </dd>
          <dt>{o.amount}</dt>
          <dd className="num">{formatEuros(order.amountCents, l)}</dd>
          {order.giftNumber && (
            <>
              <dt>{o.number}</dt>
              <dd className="num">{order.giftNumber}</dd>
            </>
          )}
          {order.state === 'paid' && (
            <>
              <dt>{o.deliver}</dt>
              <dd>{delivery}</dd>
            </>
          )}
        </dl>
        {(order.state === 'failed' || order.state === 'expired') && (
          <div>
            <Link className="btn primary" href={`/${l}/gifts`}>
              {o.again}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
