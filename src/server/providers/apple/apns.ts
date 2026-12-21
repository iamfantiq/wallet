import http2 from 'node:http2';
import { env } from '@/config/env';
import { appleCertificates } from './pass';

export type PushResult = 'sent' | 'gone' | 'retry';
export interface Pusher {
  push(passType: string, tokens: string[]): Promise<PushResult[]>;
}
/**
 * Reasons after which Apple will never accept this token again. Everything else is retried.
 * DeviceTokenNotForTopic is not one of them: it means the wrong certificate, and treating it as final
 * would unregister every phone after one configuration mistake.
 */
const GONE = new Set(['BadDeviceToken', 'Unregistered', 'ExpiredToken']);

/**
 * Pass updates use Apple's production push service, the pass certificate, the pass type as topic and an
 * empty payload. Wallet then fetches the pass itself. No push-type header is sent: Apple's documentation
 * names none for Wallet, so the real-device checklist has to confirm delivery.
 */
const live: Pusher = {
  async push(passType, tokens) {
    const c = appleCertificates(passType);
    const session = http2.connect(env().APPLE_APNS_URL, {
      cert: c.signerCert,
      key: c.signerKey,
      passphrase: c.signerKeyPassphrase,
    });
    let broken = false;
    session.on('error', () => (broken = true));
    const timer = setTimeout(() => session.destroy(new Error('timeout')), 15_000);
    try {
      return await Promise.all(
        tokens.map(
          (token) =>
            new Promise<PushResult>((resolve) => {
              if (broken || session.destroyed) return resolve('retry');
              const req = session.request({ ':method': 'POST', ':path': `/3/device/${token}`, 'apns-topic': passType });
              let status = 0;
              let body = '';
              req.on('response', (h) => (status = Number(h[':status'])));
              req.on('data', (d) => (body += d));
              req.on('error', () => resolve('retry'));
              req.on('close', () => {
                if (status === 200) return resolve('sent');
                let reason = '';
                try {
                  reason = JSON.parse(body).reason;
                } catch {}
                resolve(status === 410 || GONE.has(reason) ? 'gone' : 'retry');
              });
              req.end('{}');
            }),
        ),
      );
    } finally {
      clearTimeout(timer);
      session.close();
    }
  },
};
let override: Pusher | undefined;
export const setPusher = (p: Pusher | undefined) => void (override = p);
/** Null while pushes are switched off. Passes still refresh when the owner opens or re-adds them. */
export const pusher = (): Pusher | null => override ?? (env().APPLE_APNS_ENABLED ? live : null);
