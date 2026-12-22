import { env, isLocal } from '@/config/env';
import type { Dictionary } from '@/i18n';

const showsInbox = () => isLocal() && env().MAIL_PROVIDER === 'sink';

export function TestInboxLink({ t }: { t: Dictionary }) {
  return showsInbox() ? (
    <>
      {' '}
      <a href="/dev/mail" target="_blank">
        {t.testInbox}
      </a>
    </>
  ) : null;
}
/** Test environments only: codes are not emailed there, so say where they are and which people exist. */
export function TestLoginHelp({ t, emails }: { t: Dictionary; emails: string[] }) {
  return showsInbox() ? (
    <div className="note warn stack">
      <p>{t.testLogin}</p>
      <ul>
        {emails.map((e) => (
          <li key={e}>
            <strong>{e}</strong>
          </li>
        ))}
      </ul>
      <a href="/dev/mail" target="_blank">
        {t.testInbox}
      </a>
    </div>
  ) : null;
}
