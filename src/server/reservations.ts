import { env } from '@/config/env';
import { fail } from '@/lib/errors';
import { fixtureReservations } from './fixture/reservations';
import type { Reservations } from './ports/reservations';

/** Fails closed: until a real adapter is registered here, nothing that depends on the booking system can run. */
const disabled = new Proxy({ name: 'disabled' } as Reservations, {
  get: (t, p) => (p === 'name' ? t.name : () => Promise.reject(notConnected())),
});
function notConnected() {
  try {
    return fail('INTEGRATION_UNAVAILABLE');
  } catch (e) {
    return e;
  }
}
export function reservations(): Reservations {
  return env().RESERVATIONS_ADAPTER === 'fixture' ? fixtureReservations : disabled;
}
