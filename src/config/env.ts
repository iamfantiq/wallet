import { z } from 'zod';

/**
 * All configuration is read here. Each integration has its own switch, and its settings are only
 * required when that switch is on, so a missing Google or Stripe key can never stop Apple passes.
 */
const flag = (d: boolean) =>
  z
    .enum(['true', 'false'])
    .default(d ? 'true' : 'false')
    .transform((v) => v === 'true');
const opt = z
  .string()
  .optional()
  .transform((v) => (v ? v : undefined));
const int = (d: number, min = 0, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max).default(d);
const key32 = z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64 encoded');

const schema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  APP_BASE_URL: z.url().default('http://localhost:3100'),
  DEFAULT_LOCALE: z.enum(['lv', 'en']).default('lv'),
  ARENA_TIME_ZONE: z.string().default('Europe/Riga'),
  ARENA_VENUE_ID: z.string().default('proballer-arena'),
  ARENA_LATITUDE: z.coerce.number().min(-90).max(90).optional(),
  ARENA_LONGITUDE: z.coerce.number().min(-180).max(180).optional(),
  ISSUER_NAME: z.string().default('ProBaller Arena'),
  SUPPORT_URL: z.url().default('https://proballer.lv'),
  // {locale} becomes lv or en
  BOOKING_URL: z.url().default('https://proballer.lv/{locale}/book'),

  DATABASE_URL: z.string().min(1),
  /** Encrypts values that must be read back (QR tokens, Apple update tokens, push tokens). */
  CARDS_ENCRYPTION_KEY: key32,
  CARDS_ENCRYPTION_KEY_ID: z.string().default('k1'),
  /** Optional previous key as "<id>:<base64>", used for reading only, during rotation. */
  CARDS_ENCRYPTION_KEY_PREVIOUS: opt,
  /** Keys the digests of short codes and device identifiers. Separate from the encryption key. */
  CARDS_DIGEST_KEY: key32,

  FEATURE_CARDS: flag(false),
  FEATURE_DESK_ISSUE: flag(false),
  FEATURE_APPLE_WALLET: flag(false),
  FEATURE_GOOGLE_WALLET: flag(false),
  FEATURE_GIFT_SALES: flag(false),
  FEATURE_SCHEDULED_EMAIL: flag(false),
  FEATURE_BATCH_ISSUE: flag(false),
  /** Emergency stop for every debit. Does not hide cards or balances. */
  CARDS_REDEMPTION_PAUSED: flag(false),

  /** "disabled" fails closed. "fixture" is the bundled stand-in for the booking system. */
  RESERVATIONS_ADAPTER: z.enum(['disabled', 'fixture']).default('disabled'),
  RENEW_WHEN_EXHAUSTED: flag(false),

  GIFT_PRESETS_CENTS: z
    .string()
    .default('2500,5000,10000')
    .transform((v) => v.split(',').map(Number))
    .pipe(z.array(z.number().int().positive()).min(1)),
  GIFT_MIN_CENTS: int(1000, 1),
  GIFT_MAX_CENTS: int(50000, 1),
  GIFT_STEP_CENTS: int(100, 1),
  /** 0 means the gift does not expire. */
  GIFT_VALID_DAYS: int(0),
  GIFT_TERMS_VERSION: opt,
  GIFT_TERMS_URL: opt,
  GIFT_CLAIM_DAYS: int(30, 1),
  GIFT_MAX_SCHEDULE_DAYS: int(365, 1),
  BATCH_MAX_ROWS: int(100, 1, 500),

  APPLE_SIGNING_MODE: z.enum(['test', 'live']).default('test'),
  APPLE_TEAM_ID: opt,
  APPLE_PASS_TYPE_MEMBER: opt,
  APPLE_PASS_TYPE_GIFT: opt,
  /** PEM text, or "file:/path". One certificate per pass type; gift falls back to member. */
  APPLE_WWDR_CERT: opt,
  APPLE_MEMBER_CERT: opt,
  APPLE_MEMBER_KEY: opt,
  APPLE_MEMBER_KEY_PASSPHRASE: opt,
  APPLE_GIFT_CERT: opt,
  APPLE_GIFT_KEY: opt,
  APPLE_GIFT_KEY_PASSPHRASE: opt,
  /** Off by default: updates are then recorded but no push leaves the server. */
  APPLE_APNS_ENABLED: flag(false),
  APPLE_APNS_URL: z.url().default('https://api.push.apple.com:443'),

  GOOGLE_ISSUER_ID: opt,
  GOOGLE_SERVICE_ACCOUNT_EMAIL: opt,
  GOOGLE_SERVICE_ACCOUNT_KEY: opt,
  GOOGLE_WALLET_API_URL: z.url().default('https://walletobjects.googleapis.com/walletobjects/v1'),
  GOOGLE_CLASS_SUFFIX: z
    .string()
    .regex(/^[\w.-]+$/)
    .default('v1'),

  PAYMENTS_PROVIDER: z.enum(['simulated', 'stripe']).default('simulated'),
  STRIPE_MODE: z.enum(['test', 'live']).default('test'),
  STRIPE_SECRET_KEY: opt,
  STRIPE_WEBHOOK_SECRET: opt,
  STRIPE_ACCOUNT_ID: opt,
  STRIPE_API_URL: opt,

  MAIL_PROVIDER: z.enum(['sink', 'smtp']).default('sink'),
  MAIL_FROM: z.string().default('ProBaller Arena <no-reply@example.test>'),
  SMTP_URL: opt,

  JOB_RUNNER_SECRET: opt,
  // Closes a hosted test site to strangers. Wallet, webhooks and jobs keep their own authentication.
  SITE_PASSWORD: z.string().min(12).optional(),
});

export type Env = z.infer<typeof schema>;

function crossChecks(e: Env): string[] {
  const missing: string[] = [];
  const need = (on: boolean, why: string, keys: (keyof Env)[]) => {
    if (on) for (const k of keys) if (e[k] === undefined) missing.push(`${k} is required when ${why}`);
  };
  need(e.FEATURE_APPLE_WALLET, 'FEATURE_APPLE_WALLET=true', [
    'APPLE_TEAM_ID',
    'APPLE_PASS_TYPE_MEMBER',
    'APPLE_WWDR_CERT',
    'APPLE_MEMBER_CERT',
    'APPLE_MEMBER_KEY',
  ]);
  need(e.FEATURE_APPLE_WALLET && !!e.APPLE_PASS_TYPE_GIFT, 'APPLE_PASS_TYPE_GIFT is set', [
    'APPLE_GIFT_CERT',
    'APPLE_GIFT_KEY',
  ]);
  need(e.FEATURE_GOOGLE_WALLET, 'FEATURE_GOOGLE_WALLET=true', [
    'GOOGLE_ISSUER_ID',
    'GOOGLE_SERVICE_ACCOUNT_EMAIL',
    'GOOGLE_SERVICE_ACCOUNT_KEY',
  ]);
  need(e.PAYMENTS_PROVIDER === 'stripe', 'PAYMENTS_PROVIDER=stripe', ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  need(e.MAIL_PROVIDER === 'smtp', 'MAIL_PROVIDER=smtp', ['SMTP_URL']);
  need(e.FEATURE_GIFT_SALES, 'FEATURE_GIFT_SALES=true', ['GIFT_TERMS_VERSION', 'GIFT_TERMS_URL']);

  if (e.GIFT_MIN_CENTS > e.GIFT_MAX_CENTS) missing.push('GIFT_MIN_CENTS must not exceed GIFT_MAX_CENTS');
  if ((e.ARENA_LATITUDE === undefined) !== (e.ARENA_LONGITUDE === undefined))
    missing.push('ARENA_LATITUDE and ARENA_LONGITUDE must be set together');
  if (e.CARDS_DIGEST_KEY === e.CARDS_ENCRYPTION_KEY)
    missing.push('CARDS_DIGEST_KEY and CARDS_ENCRYPTION_KEY must be different keys');
  const keyLive = e.STRIPE_SECRET_KEY && /^(sk|rk)_live_/.test(e.STRIPE_SECRET_KEY);
  if (keyLive && e.STRIPE_MODE !== 'live') missing.push('A live Stripe key needs STRIPE_MODE=live');

  // Development stand-ins must never carry real value.
  if (e.APP_ENV === 'production') {
    if (e.RESERVATIONS_ADAPTER === 'fixture') missing.push('RESERVATIONS_ADAPTER=fixture is not allowed in production');
    if (e.FEATURE_GIFT_SALES && e.PAYMENTS_PROVIDER === 'simulated')
      missing.push('PAYMENTS_PROVIDER=simulated cannot sell gifts in production');
    if (e.FEATURE_CARDS && e.MAIL_PROVIDER === 'sink') missing.push('MAIL_PROVIDER=sink is not allowed in production');
    if (e.FEATURE_APPLE_WALLET && e.APPLE_SIGNING_MODE === 'test')
      missing.push('APPLE_SIGNING_MODE=test is not allowed in production');
    if (!e.APP_BASE_URL.startsWith('https://')) missing.push('APP_BASE_URL must use https in production');
    if (!e.JOB_RUNNER_SECRET) missing.push('JOB_RUNNER_SECRET is required in production');
  } else if (e.STRIPE_MODE === 'live') missing.push('STRIPE_MODE=live is only allowed in production');
  return missing;
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = schema.safeParse(cleaned);
  const problems = parsed.success
    ? crossChecks(parsed.data)
    : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  // Names only. Values may be secrets.
  if (problems.length) throw new Error(`Invalid cards configuration:\n- ${problems.join('\n- ')}`);
  return parsed.data!;
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}
export const bookingUrl = (l: 'lv' | 'en') => env().BOOKING_URL.replace('{locale}', l);
/** Tests change switches at runtime. */
export function overrideEnv(patch: Partial<Env>): void {
  cached = { ...env(), ...patch };
}
export function isLocal(): boolean {
  return env().APP_ENV === 'development' || env().APP_ENV === 'test';
}
