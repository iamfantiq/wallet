/** Google Wallet uses micros. 1 cent = 10 000 micros, exact in integers. */
export function centsToMicros(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error('Amount must be whole cents');
  return (BigInt(cents) * 10_000n).toString();
}
/** For fields whose native format wants a decimal number. Built from integers, not by division. */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Amount must be whole cents');
  return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}
/** "22", "22.5" or "22,50" to cents. Null when it is not an exact amount. */
export function parseEuros(text: string): number | null {
  const m = /^\s*(\d{1,6})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
