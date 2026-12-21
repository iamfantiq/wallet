'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { dictionary, errorText, fill, type ApiError, type Lang } from '@/i18n';
import { formatDate } from '@/i18n/format';
import { parseEuros } from '@/lib/money';
import { api, useStableKey } from './client';
import { Choices, Field, Notice } from './ui';

export type Basis = { type: 'sale' | 'complimentary'; text: string };
export const toBasis = (b: Basis) =>
  b.type === 'sale' ? { type: 'sale', reference: b.text } : { type: 'complimentary', reason: b.text };
/** How the value was paid for. Free value needs its own permission, so it is only offered with it. */
export function BasisFields({
  l,
  value,
  onChange,
  allowFree,
}: {
  l: Lang;
  value: Basis;
  onChange: (b: Basis) => void;
  allowFree: boolean;
}) {
  const t = dictionary(l);
  return (
    <div className="stack">
      {allowFree && (
        <Choices
          legend={t.issue.basis}
          name="basis"
          wide
          value={value.type}
          onChange={(type) => onChange({ type, text: '' })}
          options={[
            { value: 'sale', label: t.detail.basisSale },
            { value: 'complimentary', label: t.detail.basisFree },
          ]}
        />
      )}
      <Field
        label={value.type === 'sale' ? t.detail.reference : t.detail.reason}
        required
        maxLength={value.type === 'sale' ? 80 : 200}
        value={value.text}
        onChange={(e) => onChange({ ...value, text: e.target.value })}
      />
    </div>
  );
}

/** One action: opens, asks for what it needs, confirms, reports. */
function Action(p: {
  l: Lang;
  label: string;
  help?: string;
  danger?: boolean;
  path: string;
  body: unknown;
  ready?: boolean;
  children?: React.ReactNode;
  onDone?: () => void;
}) {
  const t = dictionary(p.l);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [key, renew] = useStableKey(p.body);
  const [result, setResult] = useState<{ kind: 'good' | 'bad'; text: string } | null>(null);
  const explain = (e: ApiError) =>
    e.error === 'OVERLAPPING_PERIOD' && e.details.earliestStart
      ? `${errorText(t, e)} ${fill(t.detail.earliest, { date: formatDate(`${e.details.earliestStart}T12:00:00Z`, p.l) })}`
      : errorText(t, e);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{p.label}</summary>
      <form
        className="stack"
        style={{ padding: '8px 0 20px' }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = await api(p.path, { body: p.body, key });
          setBusy(false);
          setResult(r.ok ? { kind: 'good', text: t.detail.done } : { kind: 'bad', text: explain(r.error) });
          if (!r.ok) return;
          renew();
          p.onDone?.();
          router.refresh();
        }}
      >
        {p.help && <p className="small muted">{p.help}</p>}
        {result && <Notice kind={result.kind}>{result.text}</Notice>}
        {p.children}
        <div>
          <button className={`btn ${p.danger ? 'danger' : 'primary'}`} disabled={busy || p.ready === false}>
            {t.detail.confirm}
          </button>
        </div>
      </form>
    </details>
  );
}
interface Can {
  suspend: boolean;
  refund: boolean;
  replace: boolean;
  resend: boolean;
  renew: boolean;
  free: boolean;
  adjust: boolean;
}
export function CardAdmin(p: {
  l: Lang;
  id: string;
  type: 'membership' | 'gift';
  status: string;
  claimed: boolean;
  can: Can;
  holds: { id: string; kind: string }[];
  startDate: string;
  canRetry: boolean;
}) {
  const t = dictionary(p.l);
  const d = t.detail;
  const [reason, setReason] = useState('');
  const [email, setEmail] = useState('');
  const [by, setBy] = useState('');
  const [start, setStart] = useState(p.startDate);
  const [basis, setBasis] = useState<Basis>({ type: 'sale', text: '' });
  const path = `/admin/cards/${p.id}`;
  const minus = /^\s*[-−–]/.test(by);
  const euros = parseEuros(by.replace(/^\s*[-−–+]/, ''));
  const delta = euros === null ? null : minus ? -euros : euros;
  const why = (
    <Field label={d.reason} required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
  );
  const done = () => setReason('');
  if (p.status === 'void') return null;
  return (
    <section className="panel">
      <h2>{d.manage}</h2>
      {p.can.suspend && !p.holds.some((h) => h.kind === 'staff') && (
        <Action l={p.l} label={d.suspend} danger path={`${path}/suspend`} body={{ reason }} onDone={done}>
          {why}
        </Action>
      )}
      {p.holds
        .filter((h) => (h.kind === 'dispute' || h.kind === 'refund_review' ? p.can.refund : p.can.suspend))
        .map((h) => (
          <Action
            key={h.id}
            l={p.l}
            label={`${d.resume}: ${d.holdKinds[h.kind as keyof typeof d.holdKinds]}`}
            path={`${path}/resume`}
            body={{ holdId: h.id, reason }}
            onDone={done}
          >
            {why}
          </Action>
        ))}
      {p.can.renew && p.type === 'membership' && (
        <Action
          l={p.l}
          label={d.renew}
          path={`${path}/renew`}
          body={{ startDate: start, basis: toBasis(basis) }}
          onDone={() => setBasis({ type: 'sale', text: '' })}
        >
          <Field label={d.start} type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
          <BasisFields l={p.l} value={basis} onChange={setBasis} allowFree={p.can.free} />
        </Action>
      )}
      {p.can.resend && (
        <Action l={p.l} label={d.resend} path={`${path}/resend`} body={email.trim() ? { newEmail: email } : {}}>
          {p.type === 'gift' && !p.claimed && (
            <Field
              label={`${d.newEmail} (${t.common.optional})`}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Action>
      )}
      {p.can.replace && p.claimed && (
        <Action
          l={p.l}
          label={d.replace}
          help={d.replaceHelp}
          danger
          path={`${path}/replace`}
          body={{ reason }}
          onDone={done}
        >
          {why}
        </Action>
      )}
      {p.can.adjust && p.type === 'gift' && (
        <Action
          l={p.l}
          label={d.adjust}
          path={`${path}/adjust`}
          body={{ deltaCents: delta, reason }}
          ready={!!delta}
          onDone={() => {
            setBy('');
            done();
          }}
        >
          <Field label={d.adjustBy} inputMode="text" required value={by} onChange={(e) => setBy(e.target.value)} />
          {why}
        </Action>
      )}
      {p.can.resend && p.canRetry && <Action l={p.l} label={d.retry} path={`${path}/retry`} body={{}} />}
    </section>
  );
}
export function Reverse({ l, id }: { l: Lang; id: string }) {
  const t = dictionary(l);
  const [reason, setReason] = useState('');
  return (
    <Action l={l} label={t.detail.reverse} danger path={`/admin/card-operations/${id}/reverse`} body={{ reason }}>
      <Field
        label={t.detail.reason}
        required
        maxLength={200}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Action>
  );
}
