import { Temporal } from 'temporal-polyfill';
import { env } from '@/config/env';
import { fail } from './errors';

const zone = () => env().ARENA_TIME_ZONE;
const toDate = (z: Temporal.ZonedDateTime) => new Date(z.epochMilliseconds);

/** "2027-03-15" as the start of that day in Riga. */
export function dayStart(date: string): Date {
  return toDate(plainDate(date).toZonedDateTime(zone()));
}
/** Inclusive last day to exclusive boundary: the next local midnight. */
export function dayEndExclusive(date: string): Date {
  return toDate(plainDate(date).add({ days: 1 }).toZonedDateTime(zone()));
}
export function addDays(date: string, days: number): string {
  return plainDate(date).add({ days }).toString();
}
export function localDate(at: Date): string {
  return Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(zone()).toPlainDate().toString();
}
/** The last usable day for an exclusive boundary. */
export const lastDay = (endExclusive: Date): string => localDate(new Date(endExclusive.getTime() - 1));

export function offsetIso(at: Date): string {
  return Temporal.Instant.fromEpochMilliseconds(at.getTime())
    .toZonedDateTimeISO(zone())
    .toString({ timeZoneName: 'never', fractionalSecondDigits: 0 });
}

function plainDate(date: string): Temporal.PlainDate {
  try {
    return Temporal.PlainDate.from(date, { overflow: 'reject' });
  } catch {
    return fail('INVALID_TIME');
  }
}

/**
 * A wall-clock time in Riga to an instant. Clock changes are explicit: a skipped time is refused, a
 * repeated hour needs the caller to say which one is meant.
 */
export function localToInstant(date: string, time: string, repeated?: 'first' | 'second'): Date {
  let local: Temporal.PlainDateTime;
  try {
    local = Temporal.PlainDateTime.from(`${date}T${time}`, { overflow: 'reject' });
  } catch {
    return fail('INVALID_TIME');
  }
  const a = local.toZonedDateTime(zone(), { disambiguation: 'earlier' });
  const b = local.toZonedDateTime(zone(), { disambiguation: 'later' });
  if (a.epochMilliseconds === b.epochMilliseconds) return toDate(a);
  if (!a.toPlainDateTime().equals(local) || !b.toPlainDateTime().equals(local))
    return fail('INVALID_TIME', { reason: 'skipped' });
  if (!repeated) return fail('AMBIGUOUS_TIME', { first: offsetIso(toDate(a)), second: offsetIso(toDate(b)) });
  return toDate(repeated === 'first' ? a : b);
}
