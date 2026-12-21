import { notFound } from 'next/navigation';
import { env } from '@/config/env';
import { dictionary, isLocale, type Dictionary, type Lang } from '@/i18n';

/** Locale and wording for a page. Unknown locales, and everything while cards are off, are not found. */
export async function page(params: Promise<{ locale: string }>): Promise<{ l: Lang; t: Dictionary }> {
  const { locale } = await params;
  if (!isLocale(locale) || !env().FEATURE_CARDS) notFound();
  return { l: locale, t: dictionary(locale) };
}
/** Client components take plain data: dates become ISO strings, exactly as in the API. */
export type Plain<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Plain<U>[]
    : T extends object
      ? { [K in keyof T]: Plain<T[K]> }
      : T;
export const plain = <T>(v: T): Plain<T> => JSON.parse(JSON.stringify(v));
