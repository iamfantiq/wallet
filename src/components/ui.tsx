import { useId, type ReactNode } from 'react';
import type { CardStatus } from '@/server/cards/model';
import type { Dictionary } from '@/i18n';

export function Notice({ kind, children }: { kind?: 'bad' | 'good' | 'warn'; children: ReactNode }) {
  return (
    <div className={`note ${kind ?? ''}`} role={kind === 'bad' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}
export function Status({ value, t }: { value: CardStatus; t: Dictionary }) {
  return <span className={`status ${value}`}>{t.status[value]}</span>;
}
type FieldProps = { label: string; hint?: string; error?: string | null } & React.InputHTMLAttributes<HTMLInputElement>;
export function Field({ label, hint, error, ...input }: FieldProps) {
  const id = useId();
  const about = [hint && `${id}h`, error && `${id}e`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={about} aria-invalid={!!error || undefined} {...input} />
      {hint && (
        <span id={`${id}h`} className="small muted">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${id}e`} className="err">
          {error}
        </span>
      )}
    </div>
  );
}
export function Choices<T extends string>(p: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  /** For labels longer than a word or two. */
  wide?: boolean;
}) {
  return (
    <fieldset>
      <legend>{p.legend}</legend>
      <div className={`opts${p.wide ? ' wide' : ''}`}>
        {p.options.map((o) => (
          <label className="opt" key={o.value}>
            <input
              type="radio"
              name={p.name}
              value={o.value}
              checked={p.value === o.value}
              onChange={() => p.onChange(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
