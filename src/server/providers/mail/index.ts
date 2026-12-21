import nodemailer from 'nodemailer';
import { env } from '@/config/env';
import { pool } from '../../db';

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Stable per logical message, so a receiving server can drop a repeated attempt. */
  key?: string;
}
export interface Mailer {
  send(m: Mail): Promise<void>;
}
/** Local sink: messages are stored for /dev/mail and never leave the machine. */
const sink: Mailer = {
  async send(m) {
    await pool().query(
      `insert into fixture.mail_sink (message_key, to_email, subject, html, body) values ($1,$2,$3,$4,$5)
       on conflict (message_key) do nothing`,
      [m.key ?? null, m.to, m.subject, m.html, m.text],
    );
  },
};
const smtp: Mailer = {
  async send(m) {
    const t = nodemailer.createTransport({
      url: env().SMTP_URL!,
      connectionTimeout: 10_000,
      socketTimeout: 15_000,
    } as never);
    try {
      const host = new URL(env().APP_BASE_URL).hostname;
      await t.sendMail({
        from: env().MAIL_FROM,
        // Structured, so nothing in the address can add a header.
        to: { name: '', address: m.to },
        subject: m.subject,
        html: m.html,
        text: m.text,
        ...(m.key && { messageId: `<${m.key}@${host}>` }),
      });
    } finally {
      t.close();
    }
  },
};
let override: Mailer | undefined;
/** Tests replace the transport to simulate an outage. */
export const setMailer = (m: Mailer | undefined) => void (override = m);
export const mailer = (): Mailer => override ?? (env().MAIL_PROVIDER === 'smtp' ? smtp : sink);
