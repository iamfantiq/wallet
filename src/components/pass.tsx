import type { CSSProperties } from 'react';
import { THEMES, type Theme } from '@/lib/themes';
import { formatEuros, formatLastDay } from '@/i18n/format';
import type { Dictionary, Lang } from '@/i18n';

/** The card as shown on the web. Values are text, so any length or alphabet stays readable. */
export function PassCard(p: {
  t: Dictionary;
  l: Lang;
  theme: Theme;
  plan: string;
  unit: 'visit' | 'eur_cent';
  left: number;
  total: number;
  holder?: string;
  number?: string;
  validUntil?: string | Date | null;
  off?: boolean;
}) {
  const c = THEMES[p.theme];
  const style = { '--c-bg': c.background, '--c-fg': c.foreground, '--c-label': c.label } as CSSProperties;
  return (
    <div className={`pass${p.off ? ' off' : ''}`} style={style}>
      <svg className="lines" viewBox="0 0 200 200" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
        <path d="M200 20h-34a80 80 0 0 0 0 160h34M200 68h-62v64h62M138 68a32 32 0 0 0 0 64" />
        <circle cx="184" cy="100" r="7" />
      </svg>
      <div className="head">
        {/* eslint-disable-next-line @next/next/no-img-element -- a small static vector needs no optimiser */}
        <img src={`/brand/logo-${c.foreground === '#ffffff' ? 'white' : 'dark'}.svg`} alt="ProBaller" />
        <span className="plan">{p.plan}</span>
      </div>
      <div>
        <span className="big num">
          {p.unit === 'visit' ? p.left : formatEuros(p.left, p.l)}
          {p.unit === 'visit' && <small>/ {p.total}</small>}
        </span>
        <div className="cap">{p.unit === 'visit' ? p.t.cards.visitsLeft : p.t.cards.creditLeft}</div>
      </div>
      <div className="foot">
        <span>{p.holder}</span>
        <span className="num">
          {p.number}
          {p.validUntil && (
            <>
              <br />
              {formatLastDay(p.validUntil, p.l)}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
