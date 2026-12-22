import { readFileSync } from 'node:fs';
import { JWT } from 'google-auth-library';
import { importPKCS8, SignJWT } from 'jose';
import { bookingUrl, env } from '@/config/env';
import { fail } from '@/lib/errors';
import { log } from '@/lib/log';
import { THEMES } from '@/lib/themes';
import { centsToMicros } from '@/lib/money';
import { formatLastDay } from '@/i18n/format';
import { offsetIso } from '@/lib/time';
import { limit } from '../../rate-limit';
import { maybe, one, pool, transaction } from '../../db';
import type { CustomerSession } from '../../auth/sessions';
import { ownedCard } from '../../cards/queries';
import { coversText, passContent, TEXT, type PassContent, type WalletPass } from '../content';

/** Field names follow Google's published v1 types (@googleapis/walletobjects). */
type Resource = 'genericObject' | 'giftCardObject' | 'genericClass' | 'giftCardClass';
export interface GoogleApi {
  call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', resource: Resource, id: string | null, body?: object): Promise<number>;
}
const key = () => {
  const v = env().GOOGLE_SERVICE_ACCOUNT_KEY!;
  return v.startsWith('file:') ? readFileSync(v.slice(5), 'utf8') : v.replaceAll('\\n', '\n');
};
let client: JWT | undefined;
const live: GoogleApi = {
  async call(method, resource, id, body) {
    client ??= new JWT({
      email: env().GOOGLE_SERVICE_ACCOUNT_EMAIL,
      key: key(),
      scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'],
    });
    const r = await client.request({
      url: `${env().GOOGLE_WALLET_API_URL}/${resource}${id ? `/${encodeURIComponent(id)}` : ''}`,
      method,
      data: body,
      timeout: 15_000,
      // 404 and 409 are answers here: "create it" and "already there".
      validateStatus: (s: number) => (s >= 200 && s < 300) || s === 404 || s === 409,
    });
    return r.status;
  },
};
let override: GoogleApi | undefined;
export const setGoogleApi = (a: GoogleApi | undefined) => void (override = a);
const api = () => override ?? live;

const lv = (values: { lv: string; en: string }, main: 'lv' | 'en') => ({
  defaultValue: { language: main, value: values[main] },
  translatedValues: (['lv', 'en'] as const)
    .filter((l) => l !== main)
    .map((language) => ({ language, value: values[language] })),
});
const classId = (gift: boolean) =>
  `${env().GOOGLE_ISSUER_ID}.proballer_${gift ? 'gift' : 'member'}_${env().GOOGLE_CLASS_SUFFIX}`;

export function googleClass(gift: boolean): object {
  const id = classId(gift);
  const links = { uris: [{ uri: bookingUrl('lv'), description: TEXT.en.book, id: 'book' }] };
  return gift
    ? {
        id,
        issuerName: env().ISSUER_NAME,
        merchantName: env().ISSUER_NAME,
        allowBarcodeRedemption: true,
        reviewStatus: 'UNDER_REVIEW',
        multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
        linksModuleData: links,
      }
    : { id, multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES', linksModuleData: links };
}

/** The complete object. A retired one carries no barcode, name or balance. */
export function googleObject({ pass, card, ownerName, qr, retired }: PassContent): object {
  const gift = card.row.type === 'gift';
  const l = card.row.locale;
  const theme = THEMES[card.row.product.theme];
  const base = { id: pass.serial, classId: classId(gift) };
  const text = (id: string, header: string, body: string) => ({ id, header, body });
  if (retired) {
    const info = [text('status', TEXT[l].status!, TEXT[l].replaced_info!)];
    const micros = { micros: '0', currencyCode: 'EUR' };
    return gift
      ? { ...base, state: 'INACTIVE', cardNumber: card.row.public_number, balance: micros, textModulesData: info }
      : {
          ...base,
          state: 'INACTIVE',
          cardTitle: lv({ lv: env().ISSUER_NAME, en: env().ISSUER_NAME }, l),
          header: lv({ lv: TEXT.lv.replaced!, en: TEXT.en.replaced! }, l),
          hexBackgroundColor: theme.background,
          textModulesData: info,
        };
  }
  const state =
    card.status === 'expired' ? 'EXPIRED' : card.status === 'frozen' || card.status === 'void' ? 'INACTIVE' : 'ACTIVE';
  const barcode = qr ? { barcode: { type: 'QR_CODE', value: qr, alternateText: card.row.public_number } } : {};
  const until = card.next?.endsAt ?? card.validUntil;
  const interval = until ? { validTimeInterval: { end: { date: offsetIso(until) } } } : {};
  const validity = text(
    'until',
    TEXT[l].valid_through!,
    card.validUntil ? formatLastDay(card.validUntil, l) : TEXT[l].no_expiry!,
  );
  if (gift)
    return {
      ...base,
      state,
      cardNumber: card.row.public_number,
      balance: { micros: centsToMicros(card.left), currencyCode: 'EUR' },
      balanceUpdateTime: { date: offsetIso(pass.changed_at) },
      textModulesData: [
        text('owner', TEXT[l].owner!, ownerName),
        validity,
        text('terms', TEXT[l].terms!, TEXT[l].gift_terms!),
      ],
      ...barcode,
      ...interval,
    };
  return {
    ...base,
    state,
    genericType: 'GENERIC_GYM_MEMBERSHIP',
    cardTitle: lv({ lv: env().ISSUER_NAME, en: env().ISSUER_NAME }, l),
    subheader: lv({ lv: TEXT.lv.member!, en: TEXT.en.member! }, l),
    header: lv({ lv: ownerName, en: ownerName }, l),
    hexBackgroundColor: theme.background,
    textModulesData: [
      text('left', TEXT[l].visits_left!, `${card.left} / ${card.total}`),
      text('plan', card.row.product.name[l], coversText(card, l)),
      validity,
      text('number', TEXT[l].member_number!, card.memberNumber!),
    ],
    ...barcode,
    ...interval,
  };
}

/** Creates the object, or brings an existing one up to date. Never creates value. */
export async function syncGoogle(content: PassContent): Promise<void> {
  const gift = content.card.row.type === 'gift';
  const resource = gift ? 'giftCardObject' : 'genericObject';
  const body = googleObject(content);
  // PATCH leaves missing fields alone, so a retired object is replaced whole to drop its barcode.
  const status = await api().call(content.retired ? 'PUT' : 'PATCH', resource, content.pass.serial, body);
  if (status !== 404 || content.retired) return;
  const made = await api().call('POST', resource, null, body);
  if (made === 404 || made === 409) {
    if (made === 404) await ensureClass(gift);
    await api().call(made === 404 ? 'POST' : 'PATCH', resource, made === 404 ? null : content.pass.serial, body);
  }
}
async function ensureClass(gift: boolean) {
  const r = gift ? 'giftCardClass' : 'genericClass';
  if ((await api().call('GET', r, classId(gift))) === 404) await api().call('POST', r, null, googleClass(gift));
}

/** Returns a short-lived signed link that saves one existing object to the owner's Google Wallet. */
export async function googleSaveLink(s: CustomerSession, cardId: string): Promise<{ url: string }> {
  if (!env().FEATURE_GOOGLE_WALLET) fail('FEATURE_DISABLED');
  await limit(`google:${s.customerRef}`, 20, 600);
  const passId = await transaction(async (tx) => {
    const c = await ownedCard(tx, s, cardId, { lock: true });
    if (c.row.state !== 'active' || !c.credential) fail('VOID');
    const found = await maybe<WalletPass>(
      tx,
      `select * from cards.wallet_passes where credential_id = $1 and provider = 'google'`,
      [c.credential!.id],
    );
    if (found) return found.id;
    const gift = c.row.type === 'gift';
    const tag = await one<{ value: number }>(tx, 'update cards.update_counter set value = value + 1 returning value');
    return (
      await one<WalletPass>(
        tx,
        `insert into cards.wallet_passes (card_id, credential_id, provider, pass_type, serial, update_tag)
         values ($1,$2,'google',$3,$4,$5) returning *`,
        [
          cardId,
          c.credential!.id,
          classId(gift),
          `${env().GOOGLE_ISSUER_ID}.${cardId}.g${c.credential!.generation}`,
          tag.value,
        ],
      )
    ).id;
  });
  try {
    await syncPassExclusive(passId, syncGoogle);
  } catch {
    // The web card and Apple keep working. The queue retries, and so can the customer.
    log.warn('google wallet is unavailable', { provider: 'google' });
    return fail('PROVIDER_PENDING', { provider: 'google' });
  }
  const pass = await one<WalletPass>(pool(), 'select * from cards.wallet_passes where id = $1', [passId]);
  const gift = pass.pass_type === classId(true);
  const object = { id: pass.serial, classId: pass.pass_type };
  const jwt = await new SignJWT({
    typ: 'savetowallet',
    origins: [new URL(env().APP_BASE_URL).origin],
    payload: gift ? { giftCardObjects: [object] } : { genericObjects: [object] },
  })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(env().GOOGLE_SERVICE_ACCOUNT_EMAIL!)
    .setAudience('google')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(await importPKCS8(key(), 'RS256'));
  return { url: `https://pay.google.com/gp/v/save/${jwt}` };
}

/**
 * One update at a time per pass. The state is read after the lock is taken, so whichever job runs last
 * sends the newest version and an older job can never overwrite it.
 */
export async function syncPassExclusive(passId: string, send: (c: PassContent) => Promise<void>): Promise<void> {
  await transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 7))', [passId]);
    const content = await passContent(tx, passId);
    if (!content || content.pass.synced_tag >= content.pass.update_tag) return;
    await send(content);
    await tx.query(
      `update cards.wallet_passes set synced_tag = $2, last_error = null,
         sync_state = case when update_tag = $2 then 'synced' else 'pending' end where id = $1`,
      [passId, content.pass.update_tag],
    );
  });
}
