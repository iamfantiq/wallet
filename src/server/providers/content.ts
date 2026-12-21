import type { Lang } from '../ports/reservations';
import { qrPayload } from '../cards/credentials';
import { loadCard, type Card } from '../cards/model';
import { maybe, type Tx } from '../db';
import { reservations } from '../reservations';

export interface WalletPass {
  id: string;
  card_id: string;
  credential_id: string;
  provider: 'apple' | 'google';
  pass_type: string;
  serial: string;
  auth_digest: Buffer | null;
  auth_sealed: string | null;
  update_tag: number;
  synced_tag: number;
  changed_at: Date;
  created_at: Date;
  retired_at: Date | null;
}
export interface PassContent {
  pass: WalletPass;
  card: Card;
  ownerName: string;
  /** Null for a retired pass. A retired pass also hides balance and name. */
  qr: string | null;
  retired: boolean;
}
/** What a pass shows, read from committed state at the moment of rendering. */
export async function passContent(tx: Tx, passId: string): Promise<PassContent | null> {
  const pass = await maybe<WalletPass>(tx, 'select * from cards.wallet_passes where id = $1', [passId]);
  if (!pass) return null;
  const card = await loadCard(tx, pass.card_id);
  const owner = card.row.customer_ref ? await reservations().customer(tx, card.row.customer_ref) : null;
  // Compared by generation as well as by flag: a pass can only ever show the QR it was created with.
  const current = !pass.retired_at && card.row.state === 'active' && card.credential?.id === pass.credential_id;
  return {
    pass,
    card,
    ownerName: owner?.name ?? '',
    retired: !current,
    qr: current ? qrPayload(card.credential!) : null,
  };
}

export const TEXT: Record<Lang, Record<string, string>> = {
  lv: {
    visits_left: 'ATLIKUŠIE APMEKLĒJUMI',
    credit_left: 'ATLIKUMS',
    member: 'DALĪBNIEKS',
    owner: 'ĪPAŠNIEKS',
    valid_through: 'DERĪGA LĪDZ',
    no_expiry: 'Bez termiņa',
    number: 'NUMURS',
    member_number: 'DALĪBNIEKA NR.',
    card_number: 'Kartes numurs',
    covers: 'Karte ietver',
    status: 'STATUSS',
    replaced: 'Aizstāta',
    replaced_info: 'Šī karte vairs nedarbojas. Jauno karti pievienojiet savā ProBaller kontā.',
    frozen: 'Apturēta',
    void: 'Anulēta',
    expired: 'Beigusies',
    visits_change: 'Atlikušie apmeklējumi: %@',
    credit_change: 'Dāvanu kartes atlikums: %@',
    book: 'Rezervēt laukumu',
    support: 'Palīdzība',
    terms: 'Noteikumi',
    membership_terms: 'Uzrādiet kodu administratoram. Tikai administrators var norakstīt apmeklējumu.',
    gift_terms: 'Uzrādiet kodu administratoram. Atlikumu var izmantot vairākās reizēs. Naudā netiek izmaksāts.',
    next_period: 'Nākamais periods',
    nearby: 'ProBaller Arena ir tuvumā',
  },
  en: {
    visits_left: 'VISITS LEFT',
    credit_left: 'CREDIT LEFT',
    member: 'MEMBER',
    owner: 'OWNER',
    valid_through: 'VALID THROUGH',
    no_expiry: 'No expiry',
    number: 'NUMBER',
    member_number: 'MEMBER NO.',
    card_number: 'Card number',
    covers: 'This card covers',
    status: 'STATUS',
    replaced: 'Replaced',
    replaced_info: 'This card no longer works. Add the new one from your ProBaller account.',
    frozen: 'Suspended',
    void: 'Cancelled',
    expired: 'Expired',
    visits_change: 'Visits left: %@',
    credit_change: 'Gift card balance: %@',
    book: 'Book a court',
    support: 'Help',
    terms: 'Terms',
    membership_terms: 'Show the code at reception. Only reception can use a visit.',
    gift_terms:
      'Show the code at reception. You can use the credit over several visits. It cannot be paid out in cash.',
    next_period: 'Next period',
    nearby: 'ProBaller Arena is nearby',
  },
};
/** Card colours, shared by Apple, Google and the web card. */
export const THEMES = {
  silver: { background: '#d9dbdf', foreground: '#15161a', label: '#4b4e57' },
  platinum: { background: '#3b3e46', foreground: '#ffffff', label: '#c9ccd4' },
  black: { background: '#0d0d0f', foreground: '#ffffff', label: '#ff8a45' },
  orange: { background: '#f26a1b', foreground: '#15161a', label: '#3a1a05' },
  night: { background: '#17233f', foreground: '#ffffff', label: '#b9c6e6' },
  court: { background: '#8a4b23', foreground: '#ffffff', label: '#f6dcc6' },
} as const;
export const coversText = (c: Card, l: Lang) =>
  c.row.product.courts
    ? `${c.total} × ${c.row.product.minutes} min · ${c.row.product.courts.join(' / ')} ${l === 'lv' ? 'laukums' : 'court'}`
    : '';
