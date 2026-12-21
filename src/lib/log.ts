/** Structured logs with an allowlist: only these fields are ever written, so secrets cannot slip in. */
const SAFE = ['code', 'status', 'kind', 'provider', 'attempt', 'count', 'id', 'job', 'event', 'ms', 'stage'] as const;
type Fields = Partial<Record<(typeof SAFE)[number], string | number | boolean | undefined>>;

function write(level: string, message: string, fields: Fields) {
  const row: Record<string, unknown> = { at: new Date().toISOString(), level, message };
  for (const k of SAFE) if (fields[k] !== undefined) row[k] = fields[k];
  // eslint-disable-next-line no-console
  console[level === 'error' ? 'error' : 'log'](JSON.stringify(row));
}
export const log = {
  info: (m: string, f: Fields = {}) => write('info', m, f),
  warn: (m: string, f: Fields = {}) => write('warn', m, f),
  error: (m: string, f: Fields = {}) => write('error', m, f),
};
/** Provider errors may echo tokens or addresses. Keep the shape, drop anything long or address-like. */
export function safeError(e: unknown): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error';
  return raw
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/\S+@\S+/g, '[email]')
    .replace(/[\w+/=.-]{24,}/g, '[redacted]')
    .slice(0, 300);
}
