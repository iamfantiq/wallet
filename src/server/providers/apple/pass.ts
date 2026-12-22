import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PKPass } from 'passkit-generator';
import { bookingUrl, env } from '@/config/env';
import { unseal } from '@/lib/crypto';
import { THEMES } from '@/lib/themes';
import { centsToDecimal } from '@/lib/money';
import { formatLastDay } from '@/i18n/format';
import { offsetIso } from '@/lib/time';
import { coversText, TEXT, type PassContent } from '../content';

export type AppleKind = 'membership' | 'gift';
export const APPLE_MIME = 'application/vnd.apple.pkpass';

export const applePassType = (k: AppleKind): string =>
  k === 'gift' ? (env().APPLE_PASS_TYPE_GIFT ?? env().APPLE_PASS_TYPE_MEMBER!) : env().APPLE_PASS_TYPE_MEMBER!;

const pem = (v: string) => (v.startsWith('file:') ? readFileSync(v.slice(5)) : Buffer.from(v.replaceAll('\\n', '\n')));
export function appleCertificates(passType: string) {
  const e = env();
  const gift = passType === e.APPLE_PASS_TYPE_GIFT;
  return {
    wwdr: pem(e.APPLE_WWDR_CERT!),
    signerCert: pem(gift ? e.APPLE_GIFT_CERT! : e.APPLE_MEMBER_CERT!),
    signerKey: pem(gift ? e.APPLE_GIFT_KEY! : e.APPLE_MEMBER_KEY!),
    signerKeyPassphrase: gift ? e.APPLE_GIFT_KEY_PASSPHRASE : e.APPLE_MEMBER_KEY_PASSPHRASE,
  };
}
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

let images: Record<string, Buffer> | undefined;
function loadImages() {
  if (!images) {
    images = {};
    for (const base of ['icon', 'logo'])
      for (const tone of base === 'logo' ? ['-light', '-dark'] : [''])
        for (const scale of ['', '@2x', '@3x']) {
          const p = join(process.cwd(), 'assets/pass', `${base}${tone}${scale}.png`);
          if (existsSync(p)) images[`${base}${tone}${scale}`] = readFileSync(p);
        }
    if (!images.icon) throw new Error('Pass images are missing. Run: npm run assets');
  }
  return images;
}

/** Builds and signs one .pkpass from the latest committed state. */
export function buildApplePass({ pass, card, ownerName, qr, retired }: PassContent): Buffer {
  const e = env();
  const theme = THEMES[card.row.product.theme];
  const gift = card.row.type === 'gift';
  const img = loadImages();
  const tone = theme.foreground === '#ffffff' ? 'light' : 'dark';
  const files: Record<string, Buffer> = {};
  for (const s of ['', '@2x', '@3x']) {
    files[`icon${s}.png`] = img[`icon${s}`]!;
    files[`logo${s}.png`] = img[`logo-${tone}${s}`]!;
  }
  const { signerKeyPassphrase, ...certs } = appleCertificates(pass.pass_type);
  const p = new PKPass(
    files,
    { ...certs, ...(signerKeyPassphrase && { signerKeyPassphrase }) },
    {
      formatVersion: 1,
      passTypeIdentifier: pass.pass_type,
      teamIdentifier: e.APPLE_TEAM_ID!,
      organizationName: e.ISSUER_NAME,
      description: gift ? `${e.ISSUER_NAME} gift card` : `${e.ISSUER_NAME} membership`,
      serialNumber: pass.serial,
      webServiceURL: `${e.APP_BASE_URL}/api/wallet/apple`,
      authenticationToken: unseal(pass.auth_sealed!, `apple-auth:${pass.serial}`),
      backgroundColor: rgb(theme.background),
      foregroundColor: rgb(theme.foreground),
      labelColor: rgb(theme.label),
      sharingProhibited: true,
      voided: retired || card.status === 'void',
      groupingIdentifier: `proballer-${card.row.type}`,
    },
  );
  p.type = gift ? 'storeCard' : 'generic';

  // Only our own wording is localised through pass.strings. Names and numbers stay literal values.
  for (const l of ['lv', 'en'] as const) p.localize(l, TEXT[l]);
  const l = card.row.locale;

  if (retired) {
    // An old device may still fetch this. It learns that the card was replaced, and nothing else.
    p.primaryFields.push({ key: 'status', label: 'status', value: 'replaced' });
    p.backFields.push({ key: 'info', label: 'status', value: 'replaced_info' });
    return p.getAsBuffer();
  }

  const blocked =
    card.status === 'frozen'
      ? 'frozen'
      : card.status === 'void'
        ? 'void'
        : card.status === 'expired'
          ? 'expired'
          : null;
  const balance = gift
    ? {
        key: 'left',
        label: 'credit_left',
        value: Number(centsToDecimal(card.left)),
        currencyCode: 'EUR',
        changeMessage: 'credit_change',
      }
    : { key: 'left', label: 'visits_left', value: `${card.left} / ${card.total}`, changeMessage: 'visits_change' };
  p.headerFields.push(
    blocked
      ? { key: 'state', label: 'status', value: blocked }
      : { key: 'plan', label: '', value: gift ? card.row.product.name[l] : card.row.product.name[l].toUpperCase() },
  );
  p.primaryFields.push(balance);
  p.secondaryFields.push({ key: 'owner', label: gift ? 'owner' : 'member', value: ownerName });
  p.auxiliaryFields.push(
    {
      key: 'number',
      label: gift ? 'number' : 'member_number',
      value: gift ? card.row.public_number : card.memberNumber!,
    },
    {
      key: 'until',
      label: 'valid_through',
      value: card.validUntil ? formatLastDay(card.validUntil, l) : 'no_expiry',
      textAlignment: 'PKTextAlignmentRight',
    },
  );
  p.backFields.push(
    { key: 'card_number', label: 'card_number', value: card.row.public_number },
    ...(gift ? [] : [{ key: 'covers', label: 'covers', value: coversText(card, l) }]),
    ...(card.next
      ? [
          {
            key: 'next',
            label: 'next_period',
            value: `${formatLastDay(new Date(card.next.startsAt.getTime() + 1), l)} – ${formatLastDay(card.next.endsAt, l)}`,
          },
        ]
      : []),
    { key: 'book', label: 'book', value: bookingUrl(card.row.locale) },
    { key: 'help', label: 'support', value: e.SUPPORT_URL },
    { key: 'terms', label: 'terms', value: gift ? 'gift_terms' : 'membership_terms' },
  );
  if (gift && e.GIFT_TERMS_URL) p.backFields.push({ key: 'terms_url', label: '', value: e.GIFT_TERMS_URL });
  if (card.validUntil) p.setExpirationDate(new Date(offsetIso(card.next?.endsAt ?? card.validUntil)));
  if (e.ARENA_LATITUDE !== undefined && e.ARENA_LONGITUDE !== undefined)
    p.setLocations({ latitude: e.ARENA_LATITUDE, longitude: e.ARENA_LONGITUDE, relevantText: 'nearby' });
  if (qr && card.status !== 'void')
    p.setBarcodes({
      format: 'PKBarcodeFormatQR',
      message: qr,
      messageEncoding: 'iso-8859-1',
      altText: card.row.public_number,
    });
  return p.getAsBuffer();
}
