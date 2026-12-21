'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { viewClaim } from '@/server/cards/gifts';
import type { Plain } from '@/server/page';
import { dictionary, errorText, fill, type Lang } from '@/i18n';
import { formatEuros } from '@/i18n/format';
import { api, type Result } from './client';
import { PassCard } from './pass';
import { LoginForm, SignOut } from './session';
import { Notice } from './ui';

type View = Plain<Awaited<ReturnType<typeof viewClaim>>>;
/** Opening the link shows the gift. Only the button accepts it, so mail scanners and previews cannot. */
export function ClaimFlow({ l, email }: { l: Lang; email: string | null }) {
  const t = dictionary(l);
  const c = t.claim;
  const router = useRouter();
  const started = useRef(false);
  const [view, setView] = useState<Result<View> | null>(null);
  const [message, setMessage] = useState<{ kind: 'good' | 'bad'; text: string } | null>(null);
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);

  async function open(token?: string) {
    setView(null);
    setView(await api<View>('/gifts/claim/open', { body: token ? { token } : {} }));
  }
  useEffect(() => {
    const read = () => {
      const token = window.location.hash.slice(1);
      // Out of the address bar and history before anything else can read it.
      if (token) window.history.replaceState(null, '', window.location.pathname);
      if (token || !started.current) void open(token || undefined);
      started.current = true;
    };
    read();
    // A newer link opened in the same tab changes only the part after "#", which does not reload the page.
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  if (!view) return <p role="status">{t.common.loading}</p>;
  if (!view.ok) {
    const gone = view.error.error === 'NOT_FOUND' || view.error.error === 'BAD_REQUEST';
    return (
      <div className="narrow stack">
        <h1>{gone ? c.invalid : errorText(t, view.error)}</h1>
        {gone ? (
          <p>{c.invalidHelp}</p>
        ) : (
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            {t.common.retry}
          </button>
        )}
      </div>
    );
  }
  const g = view.data;
  if (g.state === 'claimed' || g.state === 'expired')
    return (
      <div className="narrow stack">
        <h1>{g.state === 'claimed' ? c.claimed : c.expired}</h1>
        <p>{g.state === 'claimed' ? c.claimedHelp : c.expiredHelp}</p>
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        {g.state === 'claimed' ? (
          <Link className="btn" href={`/${l}/cards`}>
            {t.nav.cards}
          </Link>
        ) : (
          message?.kind !== 'good' && (
            <button
              type="button"
              className="btn primary"
              onClick={async () => {
                const r = await api('/gifts/claim/renew', { method: 'POST' });
                setMessage(r.ok ? { kind: 'good', text: c.renewed } : { kind: 'bad', text: errorText(t, r.error) });
              }}
            >
              {c.renew}
            </button>
          )
        )}
      </div>
    );

  async function accept() {
    setBusy(true);
    setMessage(null);
    const r = await api<{ cardId: string }>('/gifts/claim', { method: 'POST' });
    if (r.ok) return router.push(`/${l}/cards/${r.data.cardId}`);
    setBusy(false);
    if (r.error.error === 'WRONG_ACCOUNT') return setWrong(true);
    if (r.error.error === 'ALREADY_CLAIMED' || r.error.error === 'LINK_EXPIRED') return open();
    setMessage({ kind: 'bad', text: errorText(t, r.error) });
  }
  return (
    <div className="two">
      <PassCard
        t={t}
        l={l}
        theme={g.design}
        plan={t.admin.gift}
        unit="eur_cent"
        left={g.amountCents}
        total={g.amountCents}
        holder={g.recipientName}
      />
      <div className="stack">
        <h1>{c.title}</h1>
        <p>
          {g.senderName ? fill(c.from, { name: g.senderName }) : c.anon}{' '}
          <strong className="num">{formatEuros(g.amountCents, l)}</strong>
        </p>
        {g.message && (
          <blockquote className="note" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {g.message}
          </blockquote>
        )}
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
        {g.state === 'held' ? (
          <Notice kind="warn">
            <strong>{c.held}</strong> {c.heldHelp}
          </Notice>
        ) : !email ? (
          <div className="panel stack">
            <p>{fill(c.signIn, { email: g.recipientEmail })}</p>
            <LoginForm l={l} kind="customer" />
          </div>
        ) : wrong ? (
          <>
            <Notice kind="bad">{fill(c.wrong, { email: g.recipientEmail })}</Notice>
            <SignOut kind="customer" label={c.switch} />
          </>
        ) : (
          <>
            <p className="muted small">{fill(c.signedAs, { email })}</p>
            <button type="button" className="btn go wide" disabled={busy} onClick={accept}>
              {c.accept}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
