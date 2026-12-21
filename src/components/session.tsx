'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { dictionary, errorText, type Lang } from '@/i18n';
import { api } from './client';
import { Field, Notice } from './ui';

export function LoginForm({
  l,
  kind,
  next,
  email: given,
}: {
  l: Lang;
  kind: 'customer' | 'staff';
  next?: string;
  email?: string;
}) {
  const t = dictionary(l);
  const router = useRouter();
  const [email, setEmail] = useState(given ?? '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = sent
      ? await api(`/auth/${kind}/session`, { body: { email, code } })
      : await api(`/auth/${kind}/code`, { body: { email, locale: l } });
    if (!r.ok) {
      setBusy(false);
      return setError(sent && r.error.error === 'NOT_SIGNED_IN' ? t.login.wrong : errorText(t, r.error));
    }
    if (!sent) {
      setBusy(false);
      return setSent(true);
    }
    if (next) router.replace(next);
    router.refresh();
  }
  return (
    <form className="stack" onSubmit={submit}>
      {error && <Notice kind="bad">{error}</Notice>}
      {!sent ? (
        <>
          <p className="muted">{t.login.intro}</p>
          <Field
            label={t.login.email}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button className="btn primary wide" disabled={busy}>
            {t.login.send}
          </button>
        </>
      ) : (
        <>
          <Notice>
            {t.login.sent} <strong>{email}</strong>
          </Notice>
          <Field
            label={t.login.code}
            className="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button className="btn primary wide" disabled={busy}>
            {t.login.enter}
          </button>
          <button
            type="button"
            className="plain"
            onClick={() => {
              setSent(false);
              setCode('');
              setError(null);
            }}
          >
            {t.login.other}
          </button>
        </>
      )}
    </form>
  );
}
export function SignOut({ kind, label, to }: { kind: 'customer' | 'staff'; label: string; to?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="plain"
      onClick={async () => {
        await api(`/auth/${kind}/session`, { method: 'DELETE' });
        if (to) router.replace(to);
        router.refresh();
      }}
    >
      {label}
    </button>
  );
}
/** Customer navigation. Staff pages have their own, so it steps aside there. */
export function MainNav({
  label,
  links,
  children,
}: {
  label: string;
  links: Parameters<typeof NavLinks>[0]['links'];
  children: React.ReactNode;
}) {
  if (usePathname().includes('/admin/')) return null;
  return (
    <nav aria-label={label}>
      <NavLinks links={links} />
      {children}
    </nav>
  );
}
export function NavLinks({ links }: { links: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  return links.map((x) => (
    <Link
      key={x.href}
      href={x.href}
      aria-current={path === x.href || (!x.exact && path.startsWith(`${x.href}/`)) ? 'page' : undefined}
    >
      {x.label}
    </Link>
  ));
}
