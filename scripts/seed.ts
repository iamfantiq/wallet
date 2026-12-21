import { env, isLocal } from '@/config/env';
import { closePool, transaction } from '@/server/db';
import { fixtureReservations } from '@/server/fixture/reservations';
import { addBooking, addCustomer, seedCatalogue, seedStaff } from '@/server/fixture/seed';
import { periodFor } from '@/server/cards/issue';
import { localDate } from '@/lib/time';

/** Local walkthrough data. Refuses to run anywhere else. */
async function main() {
  if (!isLocal() || env().RESERVATIONS_ADAPTER !== 'fixture') throw new Error('Seeding is only for local development');
  const v = env().ARENA_VENUE_ID;
  await transaction(async (tx) => {
    await seedCatalogue(tx);
    await seedStaff(tx, v);
    const anna = await addCustomer(tx, 'Anna Bērziņa-Šķēle', 'anna@example.test', '+37120000001');
    const janis = await addCustomer(tx, 'Jānis Ozoliņš', 'janis@example.test', '+37120000002');
    if (!(await fixtureReservations.membershipsOf(tx, anna)).length)
      await fixtureReservations.createMembership(tx, {
        customerRef: anna,
        productCode: 'base-m',
        ...periodFor(localDate(new Date()), 60),
        purchaseRef: 'seed-anna',
      });
    if (!(await fixtureReservations.membershipsOf(tx, janis)).length)
      await fixtureReservations.createMembership(tx, {
        customerRef: janis,
        productCode: 'pro',
        ...periodFor(localDate(new Date()), 90),
        purchaseRef: 'seed-janis',
      });
    await addBooking(tx, v, { ref: 'B-1001', customerRef: anna, hour: 18 });
    await addBooking(tx, v, { ref: 'B-1002', customerRef: anna, court: 'XL', hour: 19, priceCents: 3500 });
    await addBooking(tx, v, {
      ref: 'B-1003',
      customerRef: janis,
      court: 'XL',
      hour: 20,
      minutes: 90,
      priceCents: 5200,
      xlOffered: true,
    });
    await addBooking(tx, v, { ref: 'B-1004', customerRef: janis, hour: 21, priceCents: 2200, kind: 'group_training' });
  });
  console.log(
    'Seeded. Staff: reception@example.test, manager@example.test. Customers: anna@example.test, janis@example.test.',
  );
  console.log('Sign-in codes arrive at /dev/mail.');
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(closePool);
