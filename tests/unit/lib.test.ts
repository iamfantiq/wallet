import { describe, expect, it } from 'vitest';
import { env, parseEnv } from '@/config/env';
import { AppError } from '@/lib/errors';
import { keyedDigest, seal, unseal } from '@/lib/crypto';
import { centsToDecimal, centsToMicros, parseEuros } from '@/lib/money';
import { dayEndExclusive, dayStart, lastDay, localToInstant, offsetIso } from '@/lib/time';
import { safeError } from '@/lib/log';
import { periodFor } from '@/server/cards/issue';
import { parseQr } from '@/server/cards/credentials';
import { formatEuros, formatLastDay, visitsWord } from '@/i18n/format';
import { permissionsOf } from '@/server/auth/permissions';

const codeOf = (f: () => unknown) => {
  try {
    f();
    return 'OK';
  } catch (e) {
    return (e as AppError).code;
  }
};

describe('time in Riga', () => {
  it('16: turns wall-clock time into the right instant in winter and summer', () => {
    expect(localToInstant('2027-01-15', '09:00').toISOString()).toBe('2027-01-15T07:00:00.000Z');
    expect(localToInstant('2027-07-15', '09:00').toISOString()).toBe('2027-07-15T06:00:00.000Z');
  });
  it('16: refuses the hour skipped in spring', () => {
    expect(codeOf(() => localToInstant('2027-03-28', '03:30'))).toBe('INVALID_TIME');
    expect(localToInstant('2027-03-28', '04:00').toISOString()).toBe('2027-03-28T01:00:00.000Z');
  });
  it('16: asks which one when an hour repeats in autumn', () => {
    expect(codeOf(() => localToInstant('2027-10-31', '03:30'))).toBe('AMBIGUOUS_TIME');
    expect(localToInstant('2027-10-31', '03:30', 'first').toISOString()).toBe('2027-10-31T00:30:00.000Z');
    expect(localToInstant('2027-10-31', '03:30', 'second').toISOString()).toBe('2027-10-31T01:30:00.000Z');
  });
  it('refuses impossible dates', () => {
    for (const [d, t] of [
      ['2027-02-30', '10:00'],
      ['nope', '10:00'],
      ['2027-02-03', '25:00'],
    ] as const)
      expect(codeOf(() => localToInstant(d, t))).toBe('INVALID_TIME');
  });
  it('uses the next local midnight as the exclusive end of an inclusive day', () => {
    expect(dayStart('2027-03-28').toISOString()).toBe('2027-03-27T22:00:00.000Z');
    expect(dayEndExclusive('2027-03-28').toISOString()).toBe('2027-03-28T21:00:00.000Z');
    expect(lastDay(dayEndExclusive('2027-03-28'))).toBe('2027-03-28');
    expect(offsetIso(dayEndExclusive('2027-03-28'))).toBe('2027-03-29T00:00:00+03:00');
  });
  it('gives a 60-day card exactly 60 calendar days across a clock change', () => {
    const p = periodFor('2027-03-01', 60);
    expect(lastDay(p.endsAt)).toBe('2027-04-29');
    expect(formatLastDay(p.endsAt, 'en')).toBe('29/04/2027');
  });
});

describe('money', () => {
  it('converts cents to micros exactly', () => {
    expect(centsToMicros(1)).toBe('10000');
    expect(centsToMicros(2800)).toBe('28000000');
    expect(centsToMicros(29)).toBe('290000');
    expect(centsToMicros(Number.MAX_SAFE_INTEGER)).toBe('90071992547409910000');
    expect(() => centsToMicros(0.5)).toThrow();
  });
  it('parses and prints without floating point', () => {
    expect(parseEuros('22')).toBe(2200);
    expect(parseEuros('22,5')).toBe(2250);
    expect(parseEuros('0.29')).toBe(29);
    for (const bad of ['', '-5', '1.234', '1e3', 'abc', '1 000']) expect(parseEuros(bad)).toBeNull();
    expect(centsToDecimal(5)).toBe('0.05');
    expect(formatEuros(2800, 'en')).toBe('€28');
    expect(formatEuros(2850, 'lv').replace(/\s/g, ' ')).toBe('28,50 €');
  });
  it('declines the Latvian word for visits', () => {
    expect([1, 2, 11, 21, 0].map((n) => visitsWord(n, 'lv'))).toEqual([
      'apmeklējums',
      'apmeklējumi',
      'apmeklējumi',
      'apmeklējums',
      'apmeklējumi',
    ]);
  });
});

describe('secrets', () => {
  it('seals with a context that must match', () => {
    const s = seal('hello', 'qr:1');
    expect(unseal(s, 'qr:1')).toBe('hello');
    expect(() => unseal(s, 'qr:2')).toThrow();
    expect(seal('hello', 'qr:1')).not.toBe(s);
  });
  it('separates keyed digests by purpose', () => {
    expect(keyedDigest('a', 'x').equals(keyedDigest('b', 'x'))).toBe(false);
  });
  it('accepts only the versioned QR format', () => {
    const t = 'A'.repeat(43);
    expect(parseQr(`PBCARD1:${t}`)).toBe(t);
    for (const bad of [
      t,
      `PBCARD2:${t}`,
      `https://example.test/PBCARD1:${t}`,
      `PBCARD1:${t}x`,
      `PBCARD1:${t}\n`,
      'PB-000127',
    ])
      expect(parseQr(bad)).toBeNull();
  });
  it('keeps tokens, links and addresses out of stored errors', () => {
    const e = safeError(new Error(`failed https://x.test/${'a'.repeat(50)} for a@b.test token ${'z'.repeat(40)}`));
    expect(e).not.toMatch(/a@b|zzzz|x\.test/);
  });
});

describe('permissions', () => {
  it('needs an explicit grant for money-moving powers, and ignores grants on reception accounts', () => {
    expect(permissionsOf('manager', []).has('cards.adjust')).toBe(false);
    expect(permissionsOf('manager', ['cards.adjust']).has('cards.adjust')).toBe(true);
    expect(permissionsOf('reception', ['cards.adjust', 'cards.issue']).has('cards.adjust')).toBe(false);
    expect(permissionsOf('manager', ['anything']).size).toBe(permissionsOf('manager', []).size);
  });
});

describe('configuration', () => {
  const base = {
    DATABASE_URL: 'x',
    CARDS_ENCRYPTION_KEY: env().CARDS_ENCRYPTION_KEY,
    CARDS_DIGEST_KEY: env().CARDS_DIGEST_KEY,
  };
  it('starts with everything off and nothing else required', () => {
    const e = parseEnv(base);
    expect([e.FEATURE_CARDS, e.FEATURE_APPLE_WALLET, e.FEATURE_GOOGLE_WALLET, e.FEATURE_GIFT_SALES]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(e.RESERVATIONS_ADAPTER).toBe('disabled');
  });
  it('asks only for the settings of what is switched on', () => {
    expect(() => parseEnv({ ...base, FEATURE_GOOGLE_WALLET: 'true' })).toThrow(/GOOGLE_ISSUER_ID/);
    const m = (() => {
      try {
        parseEnv({ ...base, FEATURE_APPLE_WALLET: 'true' });
      } catch (e) {
        return (e as Error).message;
      }
    })()!;
    expect(m).toMatch(/APPLE_TEAM_ID/);
    expect(m).not.toMatch(/GOOGLE|STRIPE/);
  });
  it('refuses stand-ins in production and live payments anywhere else', () => {
    const prod = { ...base, APP_ENV: 'production', APP_BASE_URL: 'https://x.test', JOB_RUNNER_SECRET: 's' };
    expect(() => parseEnv(prod)).not.toThrow();
    expect(() => parseEnv({ ...prod, RESERVATIONS_ADAPTER: 'fixture' })).toThrow(/fixture/);
    expect(() =>
      parseEnv({ ...prod, FEATURE_GIFT_SALES: 'true', GIFT_TERMS_VERSION: '1', GIFT_TERMS_URL: 'x' }),
    ).toThrow(/simulated/);
    expect(() => parseEnv({ ...base, STRIPE_MODE: 'live' })).toThrow(/production/);
    expect(() => parseEnv({ ...base, STRIPE_SECRET_KEY: 'sk_live_x' })).toThrow(/live/i);
  });
  it('never prints a value', () => {
    expect(() => parseEnv({ ...base, CARDS_DIGEST_KEY: 'super-secret-value' })).toThrow(
      /^(?!.*super-secret-value)[\s\S]*$/,
    );
  });
});
