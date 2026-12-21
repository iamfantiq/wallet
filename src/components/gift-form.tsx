'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { dictionary, errorText, fill, type ApiError, type Lang } from '@/i18n';
import { formatDateTime, formatEuros } from '@/i18n/format';
import { parseEuros } from '@/lib/money';
import { THEMES, type Theme } from '@/lib/themes';
import { api, newKey } from './client';
import { PassCard } from './pass';
import { Choices, Field, Notice } from './ui';

const DESIGNS = ['orange', 'night', 'court'] as const satisfies Theme[];
export interface GiftRules {
  presets: number[];
  min: number;
  max: number;
  step: number;
  canSchedule: boolean;
  termsVersion: string;
  termsUrl: string;
  today: string;
}
interface Draft {
  value: string;
  custom: string;
  design: (typeof DESIGNS)[number];
  self: boolean;
  buyerEmail: string;
  recipientName: string;
  recipientEmail: string;
  senderName: string;
  message: string;
  when: 'now' | 'later';
  date: string;
  time: string;
  repeated: '' | 'first' | 'second';
  /** Kept with the draft, so returning from a cancelled payment continues the same order. */
  key: string;
}
const STORE = 'pb-gift-draft';
export const forgetGiftDraft = () => sessionStorage.removeItem(STORE);
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());

export function GiftForm({
  l,
  rules,
  email,
  cancelled,
}: {
  l: Lang;
  rules: GiftRules;
  email?: string;
  cancelled: boolean;
}) {
  const t = dictionary(l);
  const g = t.gifts;
  const router = useRouter();
  const [d, setD] = useState<Draft>({
    value: String(rules.presets[Math.min(1, rules.presets.length - 1)]),
    custom: '',
    design: 'orange',
    self: false,
    buyerEmail: email ?? '',
    recipientName: '',
    recipientEmail: '',
    senderName: '',
    message: '',
    when: 'now',
    date: '',
    time: '10:00',
    repeated: '',
    key: '',
  });
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [ready, setReady] = useState(false);
  const [terms, setTerms] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [askRepeated, setAskRepeated] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let saved: Draft | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
    } catch {
      // A damaged draft is simply ignored.
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser storage is not available during server rendering
    setD((x) => ({ ...x, key: newKey(), ...saved }));
    setReady(true);
  }, []);
  useEffect(() => {
    if (ready) sessionStorage.setItem(STORE, JSON.stringify(d));
  }, [d, ready]);

  const set = (patch: Partial<Draft>) => {
    setErrors({});
    // Any change is a different order, so it gets its own key.
    setD((x) => ({ ...x, ...patch, key: newKey() }));
  };
  const go = (n: 1 | 2 | 3) => {
    setProblem(null);
    setStep(n);
    requestAnimationFrame(() => heading.current?.focus());
  };
  const limits = { min: formatEuros(rules.min, l), max: formatEuros(rules.max, l), step: formatEuros(rules.step, l) };
  const cents = d.value === 'custom' ? parseEuros(d.custom) : Number(d.value);
  const amountOk = cents !== null && cents >= rules.min && cents <= rules.max && cents % rules.step === 0;
  const toEmail = d.self ? d.buyerEmail : d.recipientEmail;
  const delivery =
    d.when === 'now'
      ? { when: 'now' as const }
      : { when: 'later' as const, date: d.date, time: d.time, ...(d.repeated && { repeated: d.repeated }) };

  /** Shows the messages and moves to the first field that needs attention. */
  function refuse(found: Record<string, string>) {
    setErrors(found);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  }
  function explain(e: ApiError): string {
    if (e.error === 'INVALID_TIME')
      return (
        { past: g.pastTime, skipped: g.skippedTime, too_far: g.farTime }[String(e.details.reason)] ??
        t.errors.INVALID_TIME
      );
    return errorText(t, e);
  }
  function chosen(e: React.FormEvent) {
    e.preventDefault();
    if (!amountOk) return refuse({ custom: fill(g.badAmount, limits) });
    go(2);
  }
  async function detailed(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!isEmail(d.buyerEmail)) found.buyerEmail = d.buyerEmail ? g.badEmail : g.required;
    if (!d.recipientName.trim()) found.recipientName = g.required;
    if (!d.self && !isEmail(d.recipientEmail)) found.recipientEmail = d.recipientEmail ? g.badEmail : g.required;
    if (d.when === 'later' && !d.date) found.date = g.required;
    if (d.when === 'later' && !d.time) found.time = g.required;
    if (Object.keys(found).length) return refuse(found);
    setBusy(true);
    const r = await api<{ at: string | null }>('/gifts/delivery-time', { body: { delivery } });
    setBusy(false);
    if (!r.ok) {
      setProblem(null);
      if (r.error.error === 'AMBIGUOUS_TIME') return setAskRepeated(true);
      if (r.error.error === 'INVALID_TIME') return refuse({ date: explain(r.error) });
      return setProblem(explain(r.error));
    }
    setAt(r.data.at);
    go(3);
  }
  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (!terms) return refuse({ terms: g.acceptTerms });
    setBusy(true);
    setProblem(null);
    const order = {
      amountCents: cents,
      design: d.design,
      buyerEmail: d.buyerEmail,
      recipientName: d.recipientName,
      recipientEmail: toEmail,
      ...(d.senderName.trim() && { senderName: d.senderName }),
      ...(d.message.trim() && { message: d.message }),
      delivery,
      termsVersion: rules.termsVersion,
      locale: l,
    };
    const send = (key: string) => api<{ url: string }>('/gifts/checkout', { body: order, key, timeout: 30_000 });
    let r = await send(d.key);
    // The earlier attempt ended without payment: start a new one. A paid order is shown, never paid twice.
    if (!r.ok && r.error.error === 'NOT_ALLOWED_NOW') {
      const { reason, orderId } = r.error.details;
      if (reason !== 'failed' && reason !== 'expired') return router.push(`/${l}/gifts/orders/${orderId}`);
      const key = newKey();
      setD((x) => ({ ...x, key }));
      r = await send(key);
    }
    if (r.ok) return window.location.assign(r.data.url);
    setBusy(false);
    setProblem(explain(r.error));
  }

  const preview = (
    <figure className="stack sticky">
      <PassCard
        t={t}
        l={l}
        theme={d.design}
        plan={t.admin.gift}
        unit="eur_cent"
        left={amountOk ? cents : 0}
        total={amountOk ? cents : 0}
        holder={d.recipientName || undefined}
      />
      <figcaption className="small muted">{g.preview}</figcaption>
    </figure>
  );
  const title = (text: string) => (
    <h2 ref={heading} tabIndex={-1}>
      <span className="muted num">{step}/3 </span>
      {text}
    </h2>
  );
  return (
    <div className="two flip">
      <div className="stack">
        {cancelled && <Notice>{g.cancelled}</Notice>}
        {problem && <Notice kind="bad">{problem}</Notice>}
        {step === 1 && (
          <form className="stack-lg" onSubmit={chosen} noValidate>
            {title(`${g.value}, ${g.design.toLowerCase()}`)}
            <Choices
              legend={g.value}
              name="value"
              wide
              value={d.value}
              onChange={(value) => set({ value })}
              options={[
                ...rules.presets.map((c) => ({ value: String(c), label: formatEuros(c, l) as React.ReactNode })),
                { value: 'custom', label: g.custom },
              ]}
            />
            {d.value === 'custom' && (
              <Field
                label={`${g.custom}, €`}
                inputMode="decimal"
                hint={fill(g.customHelp, limits)}
                error={errors.custom}
                value={d.custom}
                onChange={(e) => set({ custom: e.target.value })}
              />
            )}
            <Choices
              legend={g.design}
              name="design"
              value={d.design}
              onChange={(design) => set({ design })}
              options={DESIGNS.map((x) => ({
                value: x,
                label: (
                  <>
                    <i className="chip" style={{ background: THEMES[x].background }} />
                    {g.designs[x]}
                  </>
                ),
              }))}
            />
            <button className="btn primary wide" disabled={!ready}>
              {g.continue}
            </button>
          </form>
        )}
        {step === 2 && (
          <form className="stack-lg" onSubmit={detailed} noValidate>
            {title(g.who)}
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={d.self} onChange={(e) => set({ self: e.target.checked })} />
                <span>{g.self}</span>
              </label>
              <Field
                label={g.buyerEmail}
                type="email"
                autoComplete="email"
                error={errors.buyerEmail}
                value={d.buyerEmail}
                onChange={(e) => set({ buyerEmail: e.target.value })}
              />
              <Field
                label={g.recipientName}
                maxLength={60}
                autoComplete="off"
                error={errors.recipientName}
                value={d.recipientName}
                onChange={(e) => set({ recipientName: e.target.value })}
              />
              {!d.self && (
                <Field
                  label={g.recipientEmail}
                  type="email"
                  autoComplete="off"
                  error={errors.recipientEmail}
                  value={d.recipientEmail}
                  onChange={(e) => set({ recipientEmail: e.target.value })}
                />
              )}
              <Field
                label={`${g.senderName} (${t.common.optional})`}
                maxLength={60}
                autoComplete="name"
                value={d.senderName}
                onChange={(e) => set({ senderName: e.target.value })}
              />
              <div className="field">
                <label htmlFor="message">
                  {g.message} ({t.common.optional})
                </label>
                <textarea
                  id="message"
                  rows={3}
                  maxLength={300}
                  aria-describedby="message-left"
                  value={d.message}
                  onChange={(e) => set({ message: e.target.value })}
                />
                <span id="message-left" className="small muted num">
                  {fill(g.left, { n: 300 - d.message.length })}
                </span>
              </div>
            </div>
            {rules.canSchedule && (
              <div className="stack">
                <Choices
                  legend={g.when}
                  name="when"
                  wide
                  value={d.when}
                  onChange={(when) => set({ when })}
                  options={[
                    { value: 'now', label: g.now },
                    { value: 'later', label: g.later },
                  ]}
                />
                {d.when === 'later' && (
                  <>
                    <Field
                      label={g.date}
                      type="date"
                      min={rules.today}
                      error={errors.date}
                      value={d.date}
                      onChange={(e) => {
                        setAskRepeated(false);
                        set({ date: e.target.value, repeated: '' });
                      }}
                    />
                    <Field
                      label={g.time}
                      type="time"
                      error={errors.time}
                      value={d.time}
                      onChange={(e) => {
                        setAskRepeated(false);
                        set({ time: e.target.value, repeated: '' });
                      }}
                    />
                    {askRepeated && (
                      <Notice kind="warn">
                        <Choices
                          legend={g.repeated}
                          name="repeated"
                          value={d.repeated}
                          onChange={(repeated) => set({ repeated })}
                          options={[
                            { value: 'first', label: g.first },
                            { value: 'second', label: g.second },
                          ]}
                        />
                      </Notice>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="row">
              <button type="button" className="btn" onClick={() => go(1)}>
                {t.common.back}
              </button>
              <button className="btn primary" disabled={busy}>
                {g.continue}
              </button>
            </div>
          </form>
        )}
        {step === 3 && (
          <form className="stack-lg" onSubmit={pay} noValidate>
            {title(g.review)}
            <dl className="dl panel">
              <dt>{g.value}</dt>
              <dd className="num">{formatEuros(cents ?? 0, l)}</dd>
              <dt>{g.design}</dt>
              <dd>{g.designs[d.design]}</dd>
              <dt>{g.recipientName}</dt>
              <dd>{d.recipientName}</dd>
              <dt>{g.recipientEmail}</dt>
              <dd>{toEmail}</dd>
              <dt>{g.buyerEmail}</dt>
              <dd>{d.buyerEmail}</dd>
              {d.senderName.trim() && (
                <>
                  <dt>{g.senderName}</dt>
                  <dd>{d.senderName}</dd>
                </>
              )}
              {d.message.trim() && (
                <>
                  <dt>{g.message}</dt>
                  <dd style={{ whiteSpace: 'pre-wrap' }}>{d.message}</dd>
                </>
              )}
              <dt>{g.delivery}</dt>
              <dd className="num">{at ? `${formatDateTime(at, l)} (${l === 'lv' ? 'Rīga' : 'Riga'})` : g.now}</dd>
            </dl>
            <div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={terms}
                  aria-invalid={!!errors.terms || undefined}
                  aria-describedby="terms-note"
                  onChange={(e) => {
                    setErrors({});
                    setTerms(e.target.checked);
                  }}
                />
                <span>{g.terms}</span>
              </label>
              <div className="field" id="terms-note">
                {errors.terms && <span className="err">{errors.terms}</span>}
                <a className="small" href={rules.termsUrl} target="_blank" rel="noreferrer">
                  {g.readTerms}
                </a>
              </div>
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => go(2)}>
                {g.edit}
              </button>
              <button className="btn primary" disabled={busy}>
                {fill(g.pay, { amount: formatEuros(cents ?? 0, l) })}
              </button>
            </div>
          </form>
        )}
      </div>
      {preview}
    </div>
  );
}
