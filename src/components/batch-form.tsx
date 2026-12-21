'use client';
import { useState } from 'react';
import type { batchResult } from '@/server/cards/batch';
import type { Plain } from '@/server/page';
import { dictionary, errorText, fill, type Lang } from '@/i18n';
import { formatEuros } from '@/i18n/format';
import { parseEuros } from '@/lib/money';
import { api, useStableKey } from './client';
import { Field, Notice } from './ui';

type Row = { name: string; email: string; amountCents: number };
export function BatchForm({ l, max }: { l: Lang; max: number }) {
  const t = dictionary(l);
  const b = t.batch;
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const [sender, setSender] = useState('ProBaller Arena');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Plain<Awaited<ReturnType<typeof batchResult>>> | null>(null);
  const total = rows?.reduce((n, r) => n + r.amountCents, 0) ?? 0;
  const input = { reason, senderName: sender, design: 'orange', locale: l, confirmedTotalCents: total, rows };
  const [key] = useStableKey(input);
  const amount = formatEuros(total, l);

  function check(e: React.FormEvent) {
    e.preventDefault();
    const found: string[] = [];
    const seen = new Set<string>();
    const list: Row[] = [];
    text.split('\n').forEach((line, i) => {
      if (!line.trim()) return;
      const [name = '', email = '', euros = ''] = line.split(/[;\t]/).map((x) => x.trim());
      const amountCents = parseEuros(euros);
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !amountCents)
        return found.push(fill(b.badRow, { n: i + 1 }));
      if (seen.has(email.toLowerCase())) return found.push(fill(b.duplicate, { n: i + 1 }));
      seen.add(email.toLowerCase());
      list.push({ name, email, amountCents });
    });
    if (list.length > max) found.push(`${t.errors.BAD_REQUEST} (max ${max})`);
    setProblems(found);
    setRows(found.length || !list.length ? null : list);
  }
  async function issue() {
    setBusy(true);
    // The same key again only retries the lines that are not issued yet.
    const r = await api<NonNullable<typeof result>>('/admin/cards/batch', { body: input, key, timeout: 120_000 });
    setBusy(false);
    if (r.ok) setResult(r.data);
    setProblems(r.ok ? [] : [errorText(t, r.error)]);
  }
  return (
    <div className="stack-lg" style={{ maxWidth: 720 }}>
      {problems.length > 0 && (
        <Notice kind="bad">
          <ul>
            {problems.slice(0, 20).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}
      {!rows ? (
        <form className="stack" onSubmit={check}>
          <div className="field">
            <label htmlFor="rows">{b.rows}</label>
            <textarea
              id="rows"
              rows={10}
              required
              placeholder={b.placeholder}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <Field label={b.from} required maxLength={60} value={sender} onChange={(e) => setSender(e.target.value)} />
          <Field
            label={t.detail.reason}
            required
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div>
            <button className="btn primary">{b.check}</button>
          </div>
        </form>
      ) : (
        <section className="stack">
          <h2 className="num" role="status">
            {result
              ? fill(b.result, { ok: result.issued, bad: result.failed })
              : fill(b.total, { count: rows.length, amount })}
          </h2>
          <div className="tablewrap">
            <table>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.email}>
                    <td>
                      {r.name}
                      <div className="small muted">{r.email}</div>
                    </td>
                    <td className="r">{formatEuros(r.amountCents, l)}</td>
                    {result && <td className="nowrap num">{result.rows[i]?.number ?? t.detail.states.failed}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row">
            {!result && (
              <button type="button" className="btn" onClick={() => setRows(null)}>
                {t.common.back}
              </button>
            )}
            {(!result || result.failed > 0) && (
              <button type="button" className="btn primary" disabled={busy} onClick={issue}>
                {result ? b.retry : fill(b.confirm, { count: rows.length })}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
