import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { env } from '@/config/env';

/** 256 bits, base64url. Used for every bearer secret. */
export const randomToken = (): string => randomBytes(32).toString('base64url');
export const randomCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** For high-entropy secrets a plain hash is enough: the input cannot be guessed. */
export const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/** For guessable input (short codes, device identifiers) the digest is keyed. */
export const keyedDigest = (purpose: string, value: string): Buffer =>
  createHmac('sha256', Buffer.from(env().CARDS_DIGEST_KEY, 'base64')).update(`${purpose}\0${value}`).digest();

/** Stable digest of a request, independent of property order. */
export const fingerprint = (value: unknown): Buffer => digest(canonical(value));
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

function keyFor(id: string): Buffer {
  const e = env();
  if (id === e.CARDS_ENCRYPTION_KEY_ID) return Buffer.from(e.CARDS_ENCRYPTION_KEY, 'base64');
  const [prevId, prev] = (e.CARDS_ENCRYPTION_KEY_PREVIOUS ?? '').split(':');
  if (prev && prevId === id) return Buffer.from(prev, 'base64');
  throw new Error('Unknown encryption key id');
}

/** AES-256-GCM. `context` is authenticated, so a sealed value cannot be moved to another column or purpose. */
export function seal(plain: string, context: string): string {
  const id = env().CARDS_ENCRYPTION_KEY_ID;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFor(id), iv);
  c.setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [id, iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}
export function unseal(sealed: string, context: string): string {
  const [id, iv, tag, body] = sealed.split('.') as [string, string, string, string];
  const d = createDecipheriv('aes-256-gcm', keyFor(id), Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}
