import type { Tx } from '../db';

/**
 * Contract between the cards module and the booking system that owns customers, membership balances
 * and bookings. See docs/integration.md for the rules an implementation must keep.
 *
 * Every mutating call receives the caller's transaction. An implementation in the same database must
 * use it. One that talks to another service must be idempotent on the reference it is given.
 */
/** The 3x3 court is bookable, and a gift can pay for it, but no membership covers it. */
export type Court = 'M' | 'XL' | '3X3';
export type Lang = 'lv' | 'en';

export interface Customer {
  ref: string;
  name: string;
  email: string;
  phone: string | null;
}
export interface Product {
  code: string;
  name: Record<Lang, string>;
  priceCents: number;
  visits: number;
  minutes: number;
  courts: Court[];
  validityDays: number;
  theme: 'silver' | 'platinum' | 'black';
}
export interface Period {
  startsAt: Date;
  endsAt: Date;
  visitsTotal: number;
  visitsLeft: number;
}
export interface Membership {
  ref: string;
  customerRef: string;
  product: Product;
  /** The period in force, or the next one to start, or the last one that ended. */
  current: Period;
  periods: Period[];
}
export interface Booking {
  ref: string;
  venueId: string;
  customerRef: string;
  court: Court;
  courtName: string;
  xlOfferedToPro: boolean;
  kind: 'court' | 'group_training';
  startsAt: Date;
  minutes: number;
  priceCents: number;
  paidCents: number;
  state: 'confirmed' | 'cancelled';
  checkedInAt: Date | null;
  /** Set when this booking already used a visit, and from which membership. */
  visitTakenFrom: string | null;
}

export interface Reservations {
  readonly name: string;
  products(tx: Tx): Promise<Product[]>;
  customer(tx: Tx, ref: string): Promise<Customer | null>;
  customerByEmail(tx: Tx, email: string): Promise<Customer | null>;
  searchCustomers(tx: Tx, text: string, limit: number): Promise<Customer[]>;
  /** Called only after the email address was verified, or by authorised staff. */
  ensureCustomer(tx: Tx, input: { email: string; name: string; phone?: string }): Promise<Customer>;

  membership(tx: Tx, ref: string, opts?: { lock?: boolean }): Promise<Membership | null>;
  membershipsOf(tx: Tx, customerRef: string): Promise<Membership[]>;
  createMembership(
    tx: Tx,
    input: { customerRef: string; productCode: string; startsAt: Date; endsAt: Date; purchaseRef: string },
  ): Promise<Membership>;
  addPeriod(
    tx: Tx,
    input: { membershipRef: string; startsAt: Date; endsAt: Date; requestRef: string },
  ): Promise<Membership>;

  bookingsFor(tx: Tx, customerRef: string, from: Date, to: Date): Promise<Booking[]>;
  booking(tx: Tx, ref: string, opts?: { lock?: boolean }): Promise<Booking | null>;
  /** Uses one visit. Must refuse a second live use of the same usageRef, whichever path created it. */
  useVisit(tx: Tx, input: { membershipRef: string; usageRef: string }): Promise<{ taken: boolean; visitsLeft: number }>;
  /** Puts a visit back once. `restored` is false when another path (such as a cancellation) already did. */
  restoreVisit(
    tx: Tx,
    input: { membershipRef: string; usageRef: string },
  ): Promise<{ restored: boolean; visitsLeft: number }>;
  checkIn(tx: Tx, bookingRef: string): Promise<void>;
  undoCheckIn(tx: Tx, bookingRef: string): Promise<void>;
  addPayment(tx: Tx, input: { bookingRef: string; amountCents: number; settlementRef: string }): Promise<void>;
  reversePayment(tx: Tx, settlementRef: string): Promise<void>;
}
