-- LOCAL STAND-IN for the ProBaller booking system. Not a migration and never applied in production.
-- It exists so the cards module can be exercised against real transactions.
create schema if not exists fixture;

create table if not exists fixture.customers (
  ref text primary key default 'cus_' || replace(gen_random_uuid()::text, '-', ''),
  name text not null,
  email text not null unique check (email = lower(email)),
  phone text
);
create table if not exists fixture.products (
  code text primary key,
  name_lv text not null, name_en text not null,
  price_cents integer not null,
  visits integer not null, minutes integer not null,
  courts text[] not null,
  validity_days integer not null,
  theme text not null
);
create table if not exists fixture.memberships (
  ref text primary key default 'mem_' || replace(gen_random_uuid()::text, '-', ''),
  customer_ref text not null references fixture.customers (ref),
  product_code text not null references fixture.products (code),
  purchase_ref text unique,
  created_at timestamptz not null default now()
);
create table if not exists fixture.membership_periods (
  id uuid primary key default gen_random_uuid(),
  membership_ref text not null references fixture.memberships (ref),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  visits_total integer not null check (visits_total > 0),
  visits_left integer not null check (visits_left between 0 and visits_total),
  request_ref text not null unique,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create table if not exists fixture.bookings (
  ref text primary key,
  venue_id text not null,
  customer_ref text not null references fixture.customers (ref),
  court text not null check (court in ('M','XL','3X3')),
  court_name text not null,
  xl_offered_to_pro boolean not null default false,
  kind text not null default 'court' check (kind in ('court','group_training')),
  starts_at timestamptz not null,
  minutes integer not null,
  price_cents integer not null,
  paid_cents integer not null default 0 check (paid_cents between 0 and price_cents),
  state text not null default 'confirmed' check (state in ('confirmed','cancelled')),
  checked_in_at timestamptz
);
create table if not exists fixture.visit_uses (
  id uuid primary key default gen_random_uuid(),
  membership_ref text not null references fixture.memberships (ref),
  period_id uuid not null references fixture.membership_periods (id),
  usage_ref text not null,
  created_at timestamptz not null default now(),
  restored_at timestamptz
);
-- One live consumption per booking or walk-in, whatever path created it.
create unique index if not exists visit_uses_live_idx on fixture.visit_uses (usage_ref) where restored_at is null;
create table if not exists fixture.booking_payments (
  settlement_ref text primary key,
  booking_ref text not null references fixture.bookings (ref),
  amount_cents integer not null check (amount_cents > 0),
  reversed_at timestamptz
);
-- Stand-in for hosted checkout.
create table if not exists fixture.checkouts (
  id text primary key,
  order_ref text not null,
  amount_cents integer not null,
  currency text not null,
  success_url text not null,
  cancel_url text not null,
  state text not null default 'open',
  payment_ref text,
  refunded_cents integer not null default 0,
  disputed boolean not null default false
);
create table if not exists fixture.mail_sink (
  id bigint generated always as identity primary key,
  message_key text unique,
  to_email text not null, subject text not null, html text not null, body text not null,
  sent_at timestamptz not null default now()
);
