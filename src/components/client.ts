'use client';
import { useMemo, useState } from 'react';
import type { ApiError } from '@/i18n';

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiError };
/** One way to call the API. A lost connection is reported as NETWORK, never as success or failure. */
export async function api<T>(
  path: string,
  o: { method?: string; body?: unknown; key?: string; timeout?: number } = {},
): Promise<Result<T>> {
  try {
    const r = await fetch(`/api${path}`, {
      method: o.method ?? (o.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(o.body !== undefined && { 'Content-Type': 'application/json' }),
        ...(o.key && { 'Idempotency-Key': o.key }),
      },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(o.timeout ?? 15_000),
    });
    const data = await r.json();
    return r.ok ? { ok: true, data } : { ok: false, error: data };
  } catch {
    return { ok: false, error: { error: 'NETWORK', details: {} } };
  }
}
export const newKey = () => crypto.randomUUID();
/**
 * The same key for the same input, so pressing a button twice repeats the request instead of adding one.
 * Call `renew` after success: doing the same thing again later is a new request.
 */
export function useStableKey(input: unknown): [key: string, renew: () => void] {
  const text = JSON.stringify(input);
  const [round, setRound] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key exactly when the input or round changes
  return [useMemo(() => newKey(), [text, round]), () => setRound((n) => n + 1)];
}
