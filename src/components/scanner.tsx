'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { inspect, prepare, Receipt } from '@/server/cards/redeem';
import type { Plain } from '@/server/page';
import type { listCards } from '@/server/cards/queries';
import { dictionary, errorText, fill, type ApiError, type Lang } from '@/i18n';
import { formatEuros, formatLastDay, formatLeft, formatTime } from '@/i18n/format';
import { parseEuros } from '@/lib/money';
import { Camera } from './camera';
import { api, newKey, useStableKey } from './client';
import { Choices, Field, Notice, Status } from './ui';

type Source = { qr: string } | { cardId: string };
type Card = Plain<Awaited<ReturnType<typeof inspect>>>;
type Plan = Plain<Awaited<ReturnType<typeof prepare>>>;
interface Pending {
  confirmationId: string;
  key: string;
}
type Screen =
  | { at: 'idle'; note?: string }
  | { at: 'camera' }
  | { at: 'loading' }
  | { at: 'card'; source: Source; card: Card; note?: string }
  | { at: 'confirm'; source: Source; card: Card; plan: Plan }
  | { at: 'checking' }
  | { at: 'unknown'; pending: Pending; note?: string }
  | { at: 'done'; receipt: Receipt };

const PENDING = 'pb-pending-redeem';
const useOnline = () =>
  useSyncExternalStore(
    (cb) => {
      window.addEventListener('online', cb);
      window.addEventListener('offline', cb);
      return () => {
        window.removeEventListener('online', cb);
        window.removeEventListener('offline', cb);
      };
    },
    () => navigator.onLine,
    () => true,
  );

export function Scanner({ l }: { l: Lang }) {
  const t = dictionary(l);
  const s = t.scan;
  const online = useOnline();
  const [screen, setScreen] = useState<Screen>({ at: 'idle' });
  const [cameraFailed, setCameraFailed] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const resumed = useRef(false);
  const show = useCallback((next: Screen) => {
    setScreen(next);
    requestAnimationFrame(() => top.current?.focus());
  }, []);

  /**
   * The answer to a confirmation got lost. Ask what happened to its key first, and only if nothing did,
   * send the same key again. The server applies one key at most once, so this can never deduct twice.
   */
  const settle = useCallback(
    async (pending: Pending) => {
      show({ at: 'checking' });
      const seen = await api<{ state: string; receipt?: Receipt }>(`/admin/card-operations/${pending.key}`, {
        timeout: 8000,
      });
      const final =
        seen.ok && !seen.data.receipt
          ? await api<{ receipt: Receipt }>('/admin/cards/redeem', {
              body: { confirmationId: pending.confirmationId },
              key: pending.key,
              timeout: 12_000,
            })
          : seen;
      if (final.ok) {
        sessionStorage.removeItem(PENDING);
        return show({ at: 'done', receipt: final.data.receipt! });
      }
      const undecided =
        !seen.ok ||
        final.error.error === 'NETWORK' ||
        final.error.error === 'INTERNAL' ||
        final.error.error === 'NOT_SIGNED_IN';
      if (undecided) return show({ at: 'unknown', pending, note: errorText(t, final.error) });
      sessionStorage.removeItem(PENDING);
      show({ at: 'idle', note: `${errorText(t, final.error)} ${s.unchanged}` });
    },
    [show, t, s],
  );
  // A reload in the middle of a confirmation must not lose track of it.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    const left = sessionStorage.getItem(PENDING);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- picks up unfinished work kept by the browser
    if (left) void settle(JSON.parse(left) as Pending);
  }, [settle]);

  async function look(source: Source) {
    show({ at: 'loading' });
    const r = await api<Card>('/admin/cards/inspect', { body: source });
    show(r.ok ? { at: 'card', source, card: r.data } : { at: 'idle', note: errorText(t, r.error) });
  }
  async function confirm(card: Card, source: Source, plan: Plan) {
    const pending = { confirmationId: plan.confirmationId, key: newKey() };
    sessionStorage.setItem(PENDING, JSON.stringify(pending));
    show({ at: 'checking' });
    const r = await api<{ receipt: Receipt }>('/admin/cards/redeem', {
      body: { confirmationId: pending.confirmationId },
      key: pending.key,
      timeout: 12_000,
    });
    if (!r.ok && (r.error.error === 'NETWORK' || r.error.error === 'INTERNAL')) return settle(pending);
    sessionStorage.removeItem(PENDING);
    if (r.ok) return show({ at: 'done', receipt: r.data.receipt });
    // Refused: show the card again with its current state and the reason.
    const again = await api<Card>('/admin/cards/inspect', { body: source });
    show({ at: 'card', source, card: again.ok ? again.data : card, note: `${errorText(t, r.error)} ${s.unchanged}` });
  }

  const scanButton = (label: string) => (
    <button
      type="button"
      className="btn go wide"
      disabled={!online}
      onClick={() => {
        setCameraFailed(false);
        show({ at: 'camera' });
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="narrow stack" ref={top} tabIndex={-1} style={{ outline: 'none' }}>
      {!online && <Notice kind="bad">{s.offline}</Notice>}
      {screen.at === 'idle' && (
        <>
          <h1>{s.title}</h1>
          {screen.note && <Notice kind="bad">{screen.note}</Notice>}
          {cameraFailed && (
            <Notice kind="warn">
              <strong>{s.denied}.</strong> {s.deniedHelp}
            </Notice>
          )}
          {scanButton(s.start)}
          <Lookup l={l} open={cameraFailed} onPick={(cardId) => look({ cardId })} />
        </>
      )}
      {screen.at === 'camera' && (
        <>
          <Camera
            label={s.aim}
            onUnavailable={() => {
              setCameraFailed(true);
              show({ at: 'idle' });
            }}
            onHidden={() => show({ at: 'idle' })}
            onCode={(text) =>
              text.startsWith('PBCARD1:') ? void look({ qr: text }) : show({ at: 'idle', note: s.notOurs })
            }
          />
          <p style={{ textAlign: 'center' }}>{s.aim}</p>
          <button type="button" className="btn wide" onClick={() => show({ at: 'idle' })}>
            {s.stop}
          </button>
        </>
      )}
      {screen.at === 'loading' && <p role="status">{t.common.loading}</p>}
      {screen.at === 'checking' && (
        <h1 role="status" style={{ padding: '80px 0', textAlign: 'center' }}>
          {s.checking}
        </h1>
      )}
      {screen.at === 'unknown' && (
        <>
          <h1>{s.unknown}</h1>
          {screen.note && <Notice kind="warn">{screen.note}</Notice>}
          <p>{s.unknownHelp}</p>
          <button type="button" className="btn go wide" onClick={() => settle(screen.pending)}>
            {s.checkAgain}
          </button>
        </>
      )}
      {screen.at === 'card' && (
        <CardView
          key={screen.card.card.id + screen.card.card.version}
          l={l}
          data={screen.card}
          source={screen.source}
          note={screen.note}
          online={online}
          onPlan={(plan) => show({ at: 'confirm', source: screen.source, card: screen.card, plan })}
          onCancel={() => show({ at: 'idle' })}
        />
      )}
      {screen.at === 'confirm' && (
        <Confirm
          l={l}
          card={screen.card}
          plan={screen.plan}
          online={online}
          onConfirm={() => confirm(screen.card, screen.source, screen.plan)}
          onBack={() => show({ at: 'card', source: screen.source, card: screen.card })}
        />
      )}
      {screen.at === 'done' && (
        <>
          <div role="status" className="note good stack" style={{ textAlign: 'center', padding: '24px 16px' }}>
            <h1>{s.done[screen.receipt.action]}</h1>
            <Swap l={l} unit={screen.receipt.unit} before={screen.receipt.before} after={screen.receipt.after} done />
          </div>
          <dl className="dl panel num">
            <dt>{s.receipt}</dt>
            <dd>{screen.receipt.receipt}</dd>
            <dt>{t.cards.cardNumber}</dt>
            <dd>{screen.receipt.cardNumber}</dd>
          </dl>
          {screen.receipt.stillDueCents > 0 && (
            <Notice kind="warn">{fill(s.stillDue, { amount: formatEuros(screen.receipt.stillDueCents, l) })}</Notice>
          )}
          {scanButton(s.another)}
          <Link className="btn wide" href={`/${l}/admin/cards/${screen.receipt.cardId}`}>
            {s.openCard}
          </Link>
        </>
      )}
    </div>
  );
}

function Swap({
  l,
  unit,
  before,
  after,
  done,
}: {
  l: Lang;
  unit: string;
  before: number;
  after: number;
  done?: boolean;
}) {
  const s = dictionary(l).scan;
  return (
    <div className="swap num">
      <span>
        {done ? s.was : s.before}
        <b>{formatLeft(before, unit, l)}</b>
      </span>
      <b aria-hidden="true">→</b>
      <span>
        {done ? s.now : s.after}
        <b>{formatLeft(after, unit, l)}</b>
      </span>
    </div>
  );
}

function Confirm(p: { l: Lang; card: Card; plan: Plan; online: boolean; onConfirm: () => void; onBack: () => void }) {
  const t = dictionary(p.l);
  const s = t.scan;
  const { plan } = p;
  const label =
    plan.action === 'gift'
      ? fill(s.confirmGift, { amount: formatEuros(plan.amountCents!, p.l) })
      : plan.action === 'visit'
        ? s.confirmVisit
        : s.confirmCheckIn;
  return (
    <>
      <h1>{label}</h1>
      <p className="muted">
        {p.card.nameToCheck ?? p.card.owner?.name} · {p.card.card.product.name[p.l]} ·{' '}
        <span className="num">{p.card.card.number}</span>
      </p>
      <div className="panel">
        <Swap l={p.l} unit={plan.unit} before={plan.before} after={plan.after} />
      </div>
      {plan.action === 'check_in' && <Notice>{s.checkInNote}</Notice>}
      {plan.stillDueCents > 0 && (
        <Notice kind="warn">{fill(s.split, { amount: formatEuros(plan.stillDueCents, p.l) })}</Notice>
      )}
      <button type="button" className="btn go wide" disabled={!p.online} onClick={p.onConfirm}>
        {label} ·{' '}
        <span className="num">
          {formatLeft(plan.before, plan.unit, p.l)} → {formatLeft(plan.after, plan.unit, p.l)}
        </span>
      </button>
      <button type="button" className="btn wide" onClick={p.onBack}>
        {t.common.back}
      </button>
    </>
  );
}

const DESK = 'desk';
function CardView(p: {
  l: Lang;
  data: Card;
  source: Source;
  note?: string;
  online: boolean;
  onPlan: (p: Plan) => void;
  onCancel: () => void;
}) {
  const { l } = p;
  const t = dictionary(l);
  const s = t.scan;
  const { card, owner, bookings } = p.data;
  const gift = card.type === 'gift';
  const usable =
    card.status === 'active' || (card.status === 'exhausted' && bookings.some((b) => b.action === 'check_in'));
  const possible = bookings.filter((b) => b.action);
  const [target, setTarget] = useState(possible.length === 1 ? possible[0]!.ref : possible.length ? '' : DESK);
  const booking = bookings.find((b) => b.ref === target);
  const [court, setCourt] = useState<'M' | 'XL' | '3X3'>(card.product.courts?.[0] ?? 'M');
  const [minutes, setMinutes] = useState('60');
  const [what, setWhat] = useState('');
  const [saleAmount, setSaleAmount] = useState('');
  const [amount, setAmount] = useState<string | null>(null);
  const [needCode, setNeedCode] = useState(!p.data.scanned);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'bad' | 'good'; text: string } | null>(
    p.note ? { kind: 'bad', text: p.note } : null,
  );

  const due = booking ? booking.dueCents : (parseEuros(saleAmount) ?? 0);
  const plain = (c: number) => (c % 100 ? (c / 100).toFixed(2).replace('.', l === 'lv' ? ',' : '.') : String(c / 100));
  const suggested = plain(Math.min(due, card.left));
  const giftCents = parseEuros(amount ?? suggested);
  // A gift QR may be a copy. Unless the booking is the owner's own, the owner confirms with a code.
  const askCode = needCode || (gift && target === DESK);
  const sale = gift
    ? { kind: 'sale', description: what, amountCents: due }
    : { kind: 'visit', cardId: card.id, court, minutes: Number(minutes) };
  const [saleKey] = useStableKey(sale);
  const fail = (e: ApiError) => {
    setBusy(false);
    if (e.error === 'OWNER_CHECK_REQUIRED') setNeedCode(true);
    setNote({ kind: 'bad', text: errorText(t, e) });
  };

  async function next(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    let to: { bookingRef: string } | { saleId: string };
    if (target === DESK) {
      const r = await api<{ saleId: string }>('/admin/desk-sales', { body: sale, key: saleKey });
      if (!r.ok) return fail(r.error);
      to = { saleId: r.data.saleId };
    } else to = { bookingRef: target };
    const r = await api<Plan>('/admin/cards/prepare', {
      body: {
        source: p.source,
        target: to,
        ...(gift && { amountCents: giftCents }),
        owner: askCode ? { code } : { personMatches: true },
      },
    });
    if (!r.ok) return fail(r.error);
    p.onPlan(r.data);
  }
  return (
    <>
      <div className="panel stack">
        <div className="row between">
          <h1 className="person">{p.data.nameToCheck ?? owner?.name ?? card.number}</h1>
          <Status value={card.status} t={t} />
        </div>
        <dl className="dl">
          <dt>{card.product.name[l]}</dt>
          <dd className="num" style={{ fontSize: '1.5rem', lineHeight: 1.1 }}>
            {gift ? formatEuros(card.left, l) : `${card.left} / ${card.total}`}
          </dd>
          <dt>{t.cards.validThrough}</dt>
          <dd className="num">{card.validUntil ? formatLastDay(card.validUntil, l) : t.cards.noExpiry}</dd>
          <dt>{t.cards.cardNumber}</dt>
          <dd className="num">{card.number}</dd>
        </dl>
      </div>
      {note && <Notice kind={note.kind}>{note.text}</Notice>}
      {p.data.paused ? (
        <Notice kind="warn">{s.paused}</Notice>
      ) : !usable ? (
        <Notice kind="bad">
          {
            {
              expired: t.errors.EXPIRED,
              frozen: t.errors.FROZEN,
              void: t.errors.VOID,
              unclaimed: t.errors.UNCLAIMED,
              not_started: t.errors.NOT_STARTED,
              exhausted: t.errors.INSUFFICIENT_BALANCE,
              active: '',
            }[card.status]
          }
        </Notice>
      ) : (
        <form className="stack-lg" onSubmit={next}>
          <fieldset>
            <legend>{s.bookings}</legend>
            {bookings.map((b) => (
              <label className="choice" key={b.ref}>
                <input
                  type="radio"
                  name="target"
                  disabled={!b.action}
                  checked={target === b.ref}
                  onChange={() => {
                    setTarget(b.ref);
                    setAmount(null);
                  }}
                />
                <span>
                  <strong className="num">
                    {formatTime(b.startsAt, l)}, {b.courtName}
                  </strong>
                  <span className="num">
                    {' '}
                    · {b.minutes} min{gift && b.dueCents > 0 && ` · ${s.due} ${formatEuros(b.dueCents, l)}`}
                  </span>
                  {b.action === 'check_in' && <span className="small muted"> · {s.confirmCheckIn}</span>}
                  {b.problem && (
                    <>
                      <br />
                      <span className="small">
                        {errorText(t, { error: b.problem.code, details: b.problem.details })}
                      </span>
                    </>
                  )}
                </span>
              </label>
            ))}
            {!bookings.length && <p className="muted">{s.noBookings}</p>}
            {(gift || card.left > 0) && (
              <label className="choice">
                <input
                  type="radio"
                  name="target"
                  checked={target === DESK}
                  onChange={() => {
                    setTarget(DESK);
                    setAmount(null);
                  }}
                />
                <span>
                  <strong>{gift ? s.sale : s.walkIn}</strong>
                </span>
              </label>
            )}
          </fieldset>
          {target === DESK && !gift && (
            <>
              {(card.product.courts?.length ?? 0) > 1 && (
                <Choices
                  legend={s.court}
                  name="court"
                  value={court}
                  onChange={setCourt}
                  options={card.product.courts!.map((c) => ({ value: c, label: c }))}
                />
              )}
              <Choices
                legend={s.minutes}
                name="minutes"
                value={minutes}
                onChange={setMinutes}
                options={['60', '90', '120'].map((m) => ({ value: m, label: m }))}
              />
            </>
          )}
          {target === DESK && gift && (
            <div className="stack">
              <Field
                label={s.saleWhat}
                required
                maxLength={120}
                value={what}
                onChange={(e) => setWhat(e.target.value)}
              />
              <Field
                label={s.saleAmount}
                inputMode="decimal"
                required
                value={saleAmount}
                onChange={(e) => {
                  setSaleAmount(e.target.value);
                  setAmount(null);
                }}
              />
            </div>
          )}
          {gift && due > 0 && (
            <Field
              label={s.amount}
              inputMode="decimal"
              required
              value={amount ?? suggested}
              onChange={(e) => setAmount(e.target.value)}
              hint={
                giftCents !== null && giftCents < due
                  ? fill(s.split, { amount: formatEuros(due - giftCents, l) })
                  : undefined
              }
            />
          )}
          {askCode && (
            <div className="stack">
              <Field
                label={s.ownerCode}
                hint={s.ownerCodeHelp}
                className="code"
                inputMode="numeric"
                autoComplete="off"
                required
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
              <div>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    const r = await api<{ sentTo: string }>(`/admin/cards/${card.id}/owner-code`, {
                      body: {},
                      key: newKey(),
                    });
                    if (r.ok) setNote({ kind: 'good', text: fill(s.codeSent, { email: owner?.email ?? '' }) });
                    else fail(r.error);
                  }}
                >
                  {s.mailCode}
                </button>
              </div>
            </div>
          )}
          {!askCode && p.data.nameToCheck && (
            <div>
              <h2>{s.check}</h2>
              <p style={{ fontSize: '1.5rem', fontWeight: 750, overflowWrap: 'anywhere' }}>{p.data.nameToCheck}</p>
            </div>
          )}
          <button
            className="btn primary wide"
            style={{ minHeight: 60 }}
            disabled={busy || !p.online || !target || (gift && !giftCents)}
          >
            {!askCode && p.data.nameToCheck ? s.matches : s.preview}
          </button>
        </form>
      )}
      <button type="button" className="btn wide" onClick={p.onCancel}>
        {t.common.cancel}
      </button>
    </>
  );
}

function Lookup({ l, open, onPick }: { l: Lang; open: boolean; onPick: (cardId: string) => void }) {
  const t = dictionary(l);
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Plain<Awaited<ReturnType<typeof listCards>>>['items'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <details open={open || undefined}>
      <summary>{t.scan.lookup}</summary>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await api<{ items: NonNullable<typeof items> }>(`/admin/cards?${new URLSearchParams({ q })}`);
          setItems(r.ok ? r.data.items : null);
          setError(r.ok ? null : errorText(t, r.error));
        }}
      >
        <Field
          label={t.scan.lookupHelp}
          type="search"
          required
          minLength={2}
          autoComplete="off"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn">{t.admin.find}</button>
        {error && <Notice kind="bad">{error}</Notice>}
        {items && (
          <ul className="stack" role="status">
            {items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="btn wide"
                  style={{ justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => onPick(c.id)}
                >
                  <span>
                    {c.holder?.name ?? c.number}
                    <br />
                    <span className="small muted num">{c.number}</span>
                  </span>
                  <Status value={c.status} t={t} />
                </button>
              </li>
            ))}
            {!items.length && <li>{t.admin.empty}</li>}
          </ul>
        )}
      </form>
    </details>
  );
}
