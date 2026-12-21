'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { issueOptions } from '@/server/cards/queries';
import type { Plain } from '@/server/page';
import { dictionary, errorText, type Lang } from '@/i18n';
import { formatEuros, formatLastDay } from '@/i18n/format';
import { parseEuros } from '@/lib/money';
import type { Theme } from '@/lib/themes';
import { BasisFields, toBasis, type Basis } from './card-admin';
import { api, useStableKey } from './client';
import { PassCard } from './pass';
import { Choices, Field, Notice } from './ui';

type Options = Plain<Awaited<ReturnType<typeof issueOptions>>>;
type Customer = Options['customers'][number];
type Kind = 'link' | 'membership' | 'gift';

export function IssueWizard({
  l,
  products,
  today,
  allowFree,
}: {
  l: Lang;
  products: Options['products'];
  today: string;
  allowFree: boolean;
}) {
  const t = dictionary(l);
  const i = t.issue;
  const [kind, setKind] = useState<Kind>('link');
  const [stage, setStage] = useState<'fill' | 'review'>('fill');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [fresh, setFresh] = useState(false);
  const [who, setWho] = useState({ name: '', email: '', phone: '' });
  const [membership, setMembership] = useState('');
  const [product, setProduct] = useState(products[0]?.code ?? '');
  const [start, setStart] = useState(today);
  const [basis, setBasis] = useState<Basis>({ type: 'sale', text: '' });
  const [gift, setGift] = useState({ amount: '50', design: 'orange' as Theme, sender: '', message: '' });
  const [locale, setLocale] = useState<Lang>('lv');
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ cardId: string; number: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const cents = parseEuros(gift.amount);
  const linked = customer?.memberships.find((m) => m.ref === membership);
  const chosen = products.find((p) => p.code === product);
  const input =
    kind === 'link'
      ? { kind, membershipRef: membership, locale, sendEmail }
      : kind === 'membership'
        ? {
            kind,
            customer: customer
              ? { ref: customer.ref }
              : { name: who.name, email: who.email, ...(who.phone.trim() && { phone: who.phone }) },
            productCode: product,
            startDate: start,
            basis: toBasis(basis),
            locale,
            sendEmail,
          }
        : {
            kind,
            amountCents: cents,
            design: gift.design,
            recipientName: who.name,
            recipientEmail: who.email,
            ...(gift.sender.trim() && { senderName: gift.sender }),
            ...(gift.message.trim() && { message: gift.message }),
            basis: toBasis(basis),
            locale,
          };
  const [key, renew] = useStableKey(input);
  const complete =
    kind === 'link' ? !!linked && !linked.cardId : kind === 'membership' ? !!(customer || fresh) : !!cents;
  const move = (s: 'fill' | 'review') => {
    setError(null);
    setStage(s);
    requestAnimationFrame(() => heading.current?.focus());
  };
  async function issue() {
    setBusy(true);
    const r = await api<{ cardId: string; number: string }>('/admin/cards/issue', { body: input, key });
    setBusy(false);
    if (!r.ok) return setError(errorText(t, r.error));
    setDone(r.data);
    renew();
  }
  if (done)
    return (
      <div className="narrow stack">
        <h2>{i.done}</h2>
        <p className="num">{done.number}</p>
        <div className="row">
          <Link className="btn primary" href={`/${l}/admin/cards/${done.cardId}`}>
            {t.cards.open}
          </Link>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDone(null);
              setCustomer(null);
              setFresh(false);
              setMembership('');
              setWho({ name: '', email: '', phone: '' });
              setBasis({ type: 'sale', text: '' });
              setGift({ ...gift, sender: '', message: '' });
              setStage('fill');
            }}
          >
            {i.another}
          </button>
        </div>
      </div>
    );

  const name = kind === 'gift' || (kind === 'membership' && !customer) ? who.name : (customer?.name ?? '');
  const preview =
    kind === 'gift' ? (
      <PassCard
        t={t}
        l={l}
        theme={gift.design}
        plan={t.admin.gift}
        unit="eur_cent"
        left={cents ?? 0}
        total={cents ?? 0}
        holder={name}
      />
    ) : kind === 'link' && linked ? (
      <PassCard
        t={t}
        l={l}
        theme={products.find((p) => p.name.en === linked.product.en)?.theme ?? 'silver'}
        plan={linked.product[l]}
        unit="visit"
        left={linked.visitsLeft}
        total={linked.visitsTotal}
        holder={name}
        validUntil={linked.endsAt}
      />
    ) : kind === 'membership' && chosen ? (
      <PassCard
        t={t}
        l={l}
        theme={chosen.theme}
        plan={chosen.name[l]}
        unit="visit"
        left={chosen.visits}
        total={chosen.visits}
        holder={name}
      />
    ) : null;
  const text = (k: keyof typeof who, label: string, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} value={who[k]} onChange={(e) => setWho({ ...who, [k]: e.target.value })} {...more} />
  );
  return (
    <div className="two flip">
      <div className="stack-lg">
        {error && <Notice kind="bad">{error}</Notice>}
        {stage === 'fill' ? (
          <form
            className="stack-lg"
            onSubmit={(e) => {
              e.preventDefault();
              if (complete) move('review');
            }}
          >
            <h2 ref={heading} tabIndex={-1} className="sr">
              {i.title}
            </h2>
            <Choices
              legend={i.what}
              name="kind"
              wide
              value={kind}
              onChange={(k) => {
                setKind(k);
                setMembership('');
              }}
              options={[
                { value: 'link', label: i.link },
                { value: 'membership', label: i.membership },
                { value: 'gift', label: i.gift },
              ]}
            />
            {kind !== 'gift' && !fresh && (
              <FindCustomer
                l={l}
                chosen={customer}
                onChoose={(c) => {
                  setCustomer(c);
                  setMembership(c?.memberships.find((m) => !m.cardId)?.ref ?? '');
                }}
                onNew={kind === 'membership' ? () => setFresh(true) : undefined}
              />
            )}
            {kind === 'link' && customer && (
              <fieldset>
                <legend>{i.product}</legend>
                {customer.memberships.map((m) => (
                  <label className="choice" key={m.ref}>
                    <input
                      type="radio"
                      name="membership"
                      disabled={!!m.cardId}
                      checked={membership === m.ref}
                      onChange={() => setMembership(m.ref)}
                    />
                    <span>
                      <strong>{m.product[l]}</strong>
                      <br />
                      <span className="small muted num">
                        {m.visitsLeft} / {m.visitsTotal} · {formatLastDay(m.endsAt, l)}
                      </span>
                      {m.cardId && (
                        <span className="small">
                          {' '}
                          · {i.hasCard}. <Link href={`/${l}/admin/cards/${m.cardId}`}>{i.openCard}</Link>
                        </span>
                      )}
                    </span>
                  </label>
                ))}
                {!customer.memberships.length && <p>{i.noMemberships}</p>}
              </fieldset>
            )}
            {kind === 'membership' && (
              <div className="stack">
                {fresh && (
                  <>
                    <div className="row between">
                      <h3>{i.newCustomer}</h3>
                      <button type="button" className="plain" onClick={() => setFresh(false)}>
                        {i.findCustomer}
                      </button>
                    </div>
                    {text('name', i.name, { required: true, maxLength: 80 })}
                    {text('email', t.login.email, { required: true, type: 'email' })}
                    {text('phone', `${i.phone} (${t.common.optional})`, { type: 'tel', maxLength: 30 })}
                  </>
                )}
                <Choices
                  legend={i.product}
                  name="product"
                  wide
                  value={product}
                  onChange={setProduct}
                  options={products.map((p) => ({
                    value: p.code,
                    label: `${p.name[l]}, ${formatEuros(p.priceCents, l)}`,
                  }))}
                />
                <Field
                  label={t.detail.start}
                  type="date"
                  required
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </div>
            )}
            {kind === 'gift' && (
              <div className="stack">
                <Field
                  label={`${t.gifts.value}, €`}
                  inputMode="decimal"
                  required
                  value={gift.amount}
                  onChange={(e) => setGift({ ...gift, amount: e.target.value })}
                />
                <Choices
                  legend={t.gifts.design}
                  name="design"
                  value={gift.design}
                  onChange={(design) => setGift({ ...gift, design })}
                  options={(['orange', 'night', 'court'] as const).map((d) => ({
                    value: d as Theme,
                    label: t.gifts.designs[d],
                  }))}
                />
                {text('name', t.gifts.recipientName, { required: true, maxLength: 60 })}
                {text('email', t.gifts.recipientEmail, { required: true, type: 'email' })}
                <Field
                  label={`${t.gifts.senderName} (${t.common.optional})`}
                  maxLength={60}
                  value={gift.sender}
                  onChange={(e) => setGift({ ...gift, sender: e.target.value })}
                />
                <Field
                  label={`${t.gifts.message} (${t.common.optional})`}
                  maxLength={300}
                  value={gift.message}
                  onChange={(e) => setGift({ ...gift, message: e.target.value })}
                />
              </div>
            )}
            {kind !== 'link' && <BasisFields l={l} value={basis} onChange={setBasis} allowFree={allowFree} />}
            <Choices
              legend={i.language}
              name="locale"
              value={locale}
              onChange={setLocale}
              options={[
                { value: 'lv', label: 'Latviešu' },
                { value: 'en', label: 'English' },
              ]}
            />
            {kind !== 'gift' && (
              <label className="check">
                <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
                <span>{i.email}</span>
              </label>
            )}
            <button className="btn primary wide" disabled={!complete}>
              {i.review}
            </button>
          </form>
        ) : (
          <section className="stack-lg">
            <h2 ref={heading} tabIndex={-1}>
              {i.review}
            </h2>
            <dl className="dl panel">
              <dt>{i.customer}</dt>
              <dd>
                {name}
                <br />
                <span className="muted">{kind === 'gift' || !customer ? who.email : customer.email}</span>
              </dd>
              {kind === 'gift' ? (
                <>
                  <dt>{t.gifts.value}</dt>
                  <dd className="num">{formatEuros(cents ?? 0, l)}</dd>
                </>
              ) : (
                <>
                  <dt>{i.product}</dt>
                  <dd>{kind === 'link' ? linked?.product[l] : chosen?.name[l]}</dd>
                </>
              )}
              {kind === 'membership' && (
                <>
                  <dt>{t.detail.start}</dt>
                  <dd className="num">{start}</dd>
                </>
              )}
              {kind !== 'link' && (
                <>
                  <dt>{basis.type === 'sale' ? t.detail.reference : t.detail.basisFree}</dt>
                  <dd>{basis.text}</dd>
                </>
              )}
              {kind !== 'gift' && (
                <>
                  <dt>{t.login.email}</dt>
                  <dd>{sendEmail ? t.common.yes : t.common.none}</dd>
                </>
              )}
            </dl>
            {kind === 'link' && <Notice>{i.linkNote}</Notice>}
            <div className="row">
              <button type="button" className="btn" onClick={() => move('fill')}>
                {t.common.back}
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={issue}>
                {i.confirm}
              </button>
            </div>
          </section>
        )}
      </div>
      {preview && (
        <figure className="stack sticky">
          {preview}
          <figcaption className="small muted">{t.gifts.preview}</figcaption>
        </figure>
      )}
    </div>
  );
}

function FindCustomer({
  l,
  chosen,
  onChoose,
  onNew,
}: {
  l: Lang;
  chosen: Customer | null;
  onChoose: (c: Customer | null) => void;
  onNew?: () => void;
}) {
  const t = dictionary(l);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Customer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      const r = await api<Options>(`/admin/cards/issue?${new URLSearchParams({ q })}`);
      if (!current) return;
      setFound(r.ok ? r.data.customers : null);
      setError(r.ok ? null : errorText(t, r.error));
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q, t]);
  if (chosen)
    return (
      <div className="panel row between">
        <span>
          <strong>{chosen.name}</strong>
          <br />
          <span className="small muted">{chosen.email}</span>
        </span>
        <button type="button" className="plain" onClick={() => onChoose(null)}>
          {t.gifts.edit}
        </button>
      </div>
    );
  return (
    <div className="stack">
      <Field
        label={t.issue.findCustomer}
        type="search"
        autoComplete="off"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          if (e.target.value.trim().length < 2) setFound(null);
        }}
      />
      {error && <Notice kind="bad">{error}</Notice>}
      {found && (
        <ul className="stack" role="status">
          {found.map((c) => (
            <li key={c.ref}>
              <button
                type="button"
                className="btn wide"
                style={{ justifyContent: 'space-between' }}
                onClick={() => onChoose(c)}
              >
                <span>{c.name}</span>
                <span className="small muted">{c.email}</span>
              </button>
            </li>
          ))}
          {!found.length && <li>{t.issue.noCustomers}</li>}
        </ul>
      )}
      {onNew && (
        <div>
          <button type="button" className="btn" onClick={onNew}>
            {t.issue.newCustomer}
          </button>
        </div>
      )}
    </div>
  );
}
