import type { Lang } from '@/server/ports/reservations';
import { en } from './en';
import { lv, type Dictionary } from './lv';

export type { Dictionary, Lang };
export const LOCALES = ['lv', 'en'] as const;
export const isLocale = (v: string): v is Lang => v === 'lv' || v === 'en';
export const dictionary = (l: Lang): Dictionary => (l === 'lv' ? lv : en);
export const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ''));

export interface ApiError {
  error: string;
  details: Record<string, unknown>;
}
/** The specific reason when there is one, otherwise the general message for the code. */
export function errorText(t: Dictionary, e: ApiError): string {
  const reason = e.details?.reason as keyof Dictionary['reasons'];
  return t.reasons[reason] ?? t.errors[e.error as keyof Dictionary['errors']] ?? t.errors.INTERNAL;
}
