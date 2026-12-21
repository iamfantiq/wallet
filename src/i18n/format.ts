import type { Lang } from '@/server/ports/reservations';

/** Shared by server and browser. The arena's zone is used everywhere, never the phone's. */
const ZONE = 'Europe/Riga';
const tag = (l: Lang) => (l === 'lv' ? 'lv-LV' : 'en-GB');

export const formatEuros = (cents: number, l: Lang) =>
  new Intl.NumberFormat(tag(l), {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(cents / 100);
export const formatDate = (d: Date | string, l: Lang) =>
  new Intl.DateTimeFormat(tag(l), { timeZone: ZONE, day: '2-digit', month: '2-digit', year: 'numeric' }).format(
    new Date(d),
  );
export const formatTime = (d: Date | string, l: Lang) =>
  new Intl.DateTimeFormat(tag(l), { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const formatDateTime = (d: Date | string, l: Lang) => `${formatDate(d, l)} ${formatTime(d, l)}`;
/** Validity ends at the next local midnight, so the last usable day is one millisecond earlier. */
export const formatLastDay = (endExclusive: Date | string, l: Lang) =>
  formatDate(new Date(new Date(endExclusive).getTime() - 1), l);

export function visitsWord(n: number, l: Lang) {
  if (l === 'en') return n === 1 ? 'visit' : 'visits';
  return n % 10 === 1 && n % 100 !== 11 ? 'apmeklējums' : 'apmeklējumi';
}
export const formatLeft = (n: number, unit: string, l: Lang) => (unit === 'visit' ? String(n) : formatEuros(n, l));
