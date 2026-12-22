import type { Tx } from '../db';
import { one } from '../db';
import { addDays, dayStart, localDate } from '@/lib/time';

/** Reference catalogue as published on proballer.lv in December 2026. Invented people only. Local use. */
export async function seedCatalogue(tx: Tx) {
  await tx.query(`insert into fixture.products (code, name_lv, name_en, price_cents, visits, minutes, courts, validity_days, theme) values
    ('base-m','Bāzes M','Base M',12000,8,60,'{M}',60,'silver'),
    ('base-xl','Bāzes XL','Base XL',17500,8,60,'{XL}',60,'platinum'),
    ('pro','Pro','Pro',30000,20,90,'{M,XL}',90,'black') on conflict do nothing`);
}
export async function seedStaff(tx: Tx, venue: string) {
  await tx.query(
    `insert into cards.staff (email, name, role, extra_permissions, venue_ids) values
      ('reception@example.test','Rūta Paraugs','reception','{}',array[$1]),
      ('manager@example.test','Mārtiņš Paraugs','manager','{cards.adjust,cards.batch,cards.refund,cards.export}',array[$1])
     on conflict do nothing`,
    [venue],
  );
}
export async function addCustomer(tx: Tx, name: string, email: string, phone?: string): Promise<string> {
  return (
    await one<{ ref: string }>(
      tx,
      `insert into fixture.customers (name, email, phone) values ($1,$2,$3) on conflict (email) do update set name = excluded.name returning ref`,
      [name, email, phone ?? null],
    )
  ).ref;
}
export async function addBooking(
  tx: Tx,
  venue: string,
  b: {
    ref: string;
    customerRef: string;
    court?: 'M' | 'XL' | '3X3';
    hour?: number;
    minutes?: number;
    priceCents?: number;
    kind?: string;
    xlOffered?: boolean;
    dayOffset?: number;
  },
) {
  const day = dayStart(addDays(localDate(new Date()), b.dayOffset ?? 0));
  await tx.query(
    `insert into fixture.bookings (ref, venue_id, customer_ref, court, court_name, xl_offered_to_pro, kind, starts_at, minutes, price_cents)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing`,
    [
      b.ref,
      venue,
      b.customerRef,
      b.court ?? 'M',
      `${b.court ?? 'M'}-1`,
      b.xlOffered ?? false,
      b.kind ?? 'court',
      new Date(day.getTime() + (b.hour ?? 18) * 3_600_000),
      b.minutes ?? 60,
      b.priceCents ?? 2200,
    ],
  );
}
