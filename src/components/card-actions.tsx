'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { dictionary, errorText, type Lang } from '@/i18n';
import { api, newKey } from './client';
import { Notice } from './ui';

type Device = 'ios' | 'android' | 'desktop';
/** The official badge file when it is installed, otherwise a plain button. Never a look-alike badge. */
const Label = ({ badge, text }: { badge: string | null; text: string }) =>
  // eslint-disable-next-line @next/next/no-img-element -- official SVG, served as is
  badge ? <img src={badge} alt={text} /> : <>{text}</>;

export function WalletButtons(p: {
  l: Lang;
  id: string;
  device: Device;
  apple: boolean;
  google: boolean;
  testSigned: boolean;
  badges: { apple: string | null; google: string | null };
  failed: boolean;
}) {
  const t = dictionary(p.l);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'good' | 'bad'; text: string } | null>(
    p.failed ? { kind: 'bad', text: t.card.walletFailed } : null,
  );
  if (!p.apple && !p.google) return <Notice>{t.card.noWallets}</Notice>;

  const apple = p.apple && (
    <a
      key="apple"
      className={p.badges.apple ? 'badge' : 'btn primary wide'}
      href={`/api/me/cards/${p.id}/apple.pkpass?l=${p.l}`}
    >
      <Label badge={p.badges.apple} text={t.card.apple} />
    </a>
  );
  const google = p.google && (
    <button
      key="google"
      type="button"
      className={p.badges.google ? 'badge plain' : 'btn primary wide'}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setMessage(null);
        const r = await api<{ url: string }>(`/me/cards/${p.id}/google-save`, { method: 'POST' });
        setBusy(false);
        if (r.ok) window.location.assign(r.data.url);
        else setMessage({ kind: 'bad', text: errorText(t, r.error) });
      }}
    >
      <Label badge={p.badges.google} text={t.card.google} />
    </button>
  );
  const [main, other] =
    p.device === 'android' ? [google || apple, google ? apple : false] : [apple || google, apple ? google : false];
  return (
    <section className="stack">
      <h2>{t.card.wallet}</h2>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {p.device === 'desktop' && (
        <button
          type="button"
          className="btn wide"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await api(`/me/cards/${p.id}/send-link`, { method: 'POST', key: newKey() });
            setBusy(false);
            setMessage(r.ok ? { kind: 'good', text: t.card.linkSent } : { kind: 'bad', text: errorText(t, r.error) });
          }}
        >
          {t.card.sendLink}
        </button>
      )}
      {main}
      {other && (
        <details>
          <summary>{t.card.otherWallet}</summary>
          {other}
        </details>
      )}
      {p.apple && p.testSigned && <p className="small muted">{t.card.testPass}</p>}
    </section>
  );
}

export function QrView({ l, id }: { l: Lang; id: string }) {
  const t = dictionary(l);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);
  async function toggle() {
    if (src) return setSrc(null);
    setError(null);
    try {
      const r = await fetch(`/api/me/cards/${id}/qr`, { cache: 'no-store' });
      if (!r.ok) return setError(errorText(t, await r.json()));
      setSrc(URL.createObjectURL(await r.blob()));
    } catch {
      setError(t.errors.NETWORK);
    }
  }
  return (
    <section className="stack">
      {error && <Notice kind="bad">{error}</Notice>}
      {src && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- private blob, must not go through the image optimiser */}
          <img className="qr" src={src} alt="QR" />
          <p className="small muted">{t.card.qrHelp}</p>
        </>
      )}
      <button type="button" className="btn wide" aria-expanded={!!src} onClick={toggle}>
        {src ? t.card.hideQr : t.card.showQr}
      </button>
    </section>
  );
}

export function OwnerCode({ l, id }: { l: Lang; id: string }) {
  const t = dictionary(l);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(() => setCode(null), 180_000);
    return () => clearTimeout(timer);
  }, [code]);
  return (
    <section className="stack">
      <h2>{t.card.ownerCode}</h2>
      <p className="small muted">{t.card.ownerCodeHelp}</p>
      {error && <Notice kind="bad">{error}</Notice>}
      {code ? (
        <output className="code num" style={{ fontWeight: 800 }}>
          {code}
        </output>
      ) : (
        <div>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const r = await api<{ code: string }>(`/me/cards/${id}/owner-code`, { method: 'POST' });
              if (r.ok) setCode(r.data.code);
              setError(r.ok ? null : errorText(t, r.error));
            }}
          >
            {t.card.getCode}
          </button>
        </div>
      )}
    </section>
  );
}

export function ReportLost({ l, id }: { l: Lang; id: string }) {
  const t = dictionary(l);
  const router = useRouter();
  const [ask, setAsk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="stack">
      <h2>{t.card.lost}</h2>
      <p className="small muted">{t.card.lostHelp}</p>
      {error && <Notice kind="bad">{error}</Notice>}
      <div className="row">
        {!ask ? (
          <button type="button" className="btn" onClick={() => setAsk(true)}>
            {t.card.lostButton}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn danger"
              autoFocus
              onClick={async () => {
                const r = await api(`/me/cards/${id}/report-lost`, { method: 'POST' });
                if (r.ok) router.refresh();
                else setError(errorText(t, r.error));
              }}
            >
              {t.card.lostConfirm}
            </button>
            <button type="button" className="btn" onClick={() => setAsk(false)}>
              {t.common.cancel}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
