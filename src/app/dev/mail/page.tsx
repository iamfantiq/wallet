import { notFound } from 'next/navigation';
import { env, isLocal } from '@/config/env';
import { many, pool } from '@/server/db';

export const dynamic = 'force-dynamic';
/** Local only: messages that would have been sent. */
export default async function DevMail() {
  if (!isLocal() || env().MAIL_PROVIDER !== 'sink') notFound();
  const mails = await many<{
    id: number;
    to_email: string;
    subject: string;
    body: string;
    html: string;
    sent_at: Date;
  }>(pool(), 'select * from fixture.mail_sink order by sent_at desc limit 50');
  return (
    <main className="stack">
      <h1>Local mail</h1>
      <p className="muted">Nothing here was sent. Newest first.</p>
      {mails.map((m, i) => (
        <article className="panel stack" key={i} data-to={m.to_email}>
          <div>
            <h2>{m.subject}</h2>
            <p className="small muted">
              {m.to_email} · {m.sent_at.toISOString()}
            </p>
          </div>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {m.body.split(/(https?:\/\/\S+)/).map((part, n) =>
              n % 2 ? (
                <a key={n} href={part}>
                  {part}
                </a>
              ) : (
                part
              ),
            )}
          </p>
          <details>
            <summary>HTML version</summary>
            <iframe
              title={m.subject}
              sandbox=""
              srcDoc={m.html}
              style={{ width: '100%', height: 560, border: '1px solid var(--line)' }}
            />
          </details>
        </article>
      ))}
    </main>
  );
}
