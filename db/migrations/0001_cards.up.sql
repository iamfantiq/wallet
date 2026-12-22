-- Digital cards module. Additive only: everything lives in its own schema and no existing table is touched.
-- customer_ref, entitlement_ref and booking_ref are opaque references owned by the booking system.
create schema cards;

create sequence cards.member_number_seq;
create sequence cards.gift_number_seq;
create sequence cards.receipt_number_seq;
create sequence cards.sale_number_seq;

-- One permanent member number per customer (PB-000127), shared by all of their memberships.
create table cards.members (
  customer_ref  text primary key,
  member_number text not null unique,
  created_at    timestamptz not null default now()
);

create table cards.cards (
  id              uuid primary key default gen_random_uuid(),
  public_number   text not null unique,
  type            text not null check (type in ('membership','gift')),
  customer_ref    text,
  -- Memberships point at the authoritative record. Their balance is never stored here.
  entitlement_ref text unique,
  state           text not null check (state in ('unclaimed','active','void')),
  origin          text not null check (origin in ('linked','desk_sale','online_sale','complimentary')),
  source_ref      text unique,
  product         jsonb not null,
  locale          text not null check (locale in ('lv','en')),
  valid_from      timestamptz,
  valid_until     timestamptz,
  version         integer not null default 1 check (version > 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (type <> 'membership' or (entitlement_ref is not null and customer_ref is not null)),
  check (type <> 'gift' or entitlement_ref is null),
  check (state <> 'unclaimed' or (type = 'gift' and customer_ref is null)),
  check (state <> 'active' or customer_ref is not null),
  check (valid_until is null or valid_from is null or valid_until > valid_from)
);
create index cards_customer_idx on cards.cards (customer_ref);
create index cards_created_idx on cards.cards (created_at desc, id);

-- Gift value is owned by this module.
create table cards.gift_accounts (
  card_id        uuid primary key references cards.cards (id),
  currency       text not null default 'EUR' check (currency = 'EUR'),
  original_cents integer not null check (original_cents > 0),
  balance_cents  integer not null check (balance_cents >= 0 and balance_cents <= original_cents),
  promotional    boolean not null default false
);

-- Independent freezes. A card is frozen while any row is unresolved, so resolving one never lifts another.
create table cards.holds (
  id            uuid primary key default gen_random_uuid(),
  card_id       uuid not null references cards.cards (id),
  kind          text not null check (kind in ('staff','reported_lost','refund_review','dispute')),
  reason        text not null,
  placed_by     text not null,
  placed_at     timestamptz not null default now(),
  resolved_by   text,
  resolved_at   timestamptz,
  resolution    text,
  check ((resolved_at is null) = (resolved_by is null))
);
create unique index holds_open_idx on cards.holds (card_id, kind) where resolved_at is null;

create table cards.credentials (
  id           uuid primary key default gen_random_uuid(),
  card_id      uuid not null references cards.cards (id),
  generation   integer not null check (generation > 0),
  token_digest bytea not null unique,
  token_sealed text not null,
  issued_at    timestamptz not null default now(),
  revoked_at   timestamptz,
  revoked_reason text,
  unique (card_id, generation)
);
create unique index credentials_current_idx on cards.credentials (card_id) where revoked_at is null;

create table cards.staff (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email)),
  name        text not null,
  role        text not null check (role in ('reception','manager')),
  -- Explicit grants on top of the role: cards.adjust, cards.batch, cards.refund, cards.export
  extra_permissions text[] not null default '{}',
  venue_ids   text[] not null,
  disabled_at timestamptz,
  created_at  timestamptz not null default now()
);

create table cards.sessions (
  id           uuid primary key default gen_random_uuid(),
  token_digest bytea not null unique,
  kind         text not null check (kind in ('customer','staff')),
  customer_ref text,
  staff_id     uuid references cards.staff (id),
  email        text not null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  check ((kind = 'customer' and customer_ref is not null and staff_id is null)
      or (kind = 'staff' and staff_id is not null and customer_ref is null))
);

create table cards.login_codes (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('customer','staff')),
  email       text not null,
  code_digest bytea not null,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index login_codes_idx on cards.login_codes (kind, email, created_at desc);

-- One-time proof that the owner is present, typed in by staff.
create table cards.owner_codes (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references cards.cards (id),
  source      text not null check (source in ('email','account')),
  code_digest bytea not null,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index owner_codes_idx on cards.owner_codes (card_id, created_at desc);

-- A walk-in visit or a counter sale. Gives every debit without a booking a unique reference.
create table cards.desk_sales (
  id            uuid primary key default gen_random_uuid(),
  reference     text not null unique,
  kind          text not null check (kind in ('visit','sale')),
  venue_id      text not null,
  customer_ref  text,
  description   text not null,
  court         text check (court in ('M','XL','3X3')),
  minutes       integer check (minutes > 0),
  amount_cents  integer not null default 0 check (amount_cents >= 0),
  gift_paid_cents integer not null default 0 check (gift_paid_cents >= 0 and gift_paid_cents <= amount_cents),
  used_at       timestamptz,
  created_by    uuid not null references cards.staff (id),
  created_at    timestamptz not null default now(),
  check (kind <> 'visit' or (court is not null and minutes is not null and customer_ref is not null)),
  check (kind <> 'sale' or amount_cents > 0)
);

create table cards.confirmations (
  id            uuid primary key default gen_random_uuid(),
  session_id    uuid not null references cards.sessions (id),
  staff_id      uuid not null references cards.staff (id),
  card_id       uuid not null references cards.cards (id),
  card_version  integer not null,
  credential_id uuid not null references cards.credentials (id),
  action        text not null check (action in ('visit','check_in','gift')),
  booking_ref   text,
  sale_id       uuid references cards.desk_sales (id),
  amount_cents  integer,
  balance_before integer not null,
  owner_check   text not null check (owner_check in ('named_person','booking_owner','email_code','account_code')),
  expires_at    timestamptz not null,
  used_at       timestamptz,
  created_at    timestamptz not null default now(),
  check ((booking_ref is null) <> (sale_id is null)),
  check ((action = 'gift') = (amount_cents is not null))
);

create table cards.batches (
  id           uuid primary key default gen_random_uuid(),
  request_key  text not null unique,
  fingerprint  bytea not null,
  staff_id     uuid not null references cards.staff (id),
  reason       text not null,
  total_cents  integer not null check (total_cents > 0),
  created_at   timestamptz not null default now()
);

create table cards.orders (
  id             uuid primary key default gen_random_uuid(),
  buyer_email    text not null,
  buyer_digest   bytea not null,
  request_key    text not null unique,
  fingerprint    bytea not null,
  amount_cents   integer not null check (amount_cents > 0),
  currency       text not null default 'EUR' check (currency = 'EUR'),
  design         text not null,
  locale         text not null check (locale in ('lv','en')),
  recipient_name  text not null,
  recipient_email text not null,
  sender_name    text,
  message        text,
  deliver_at     timestamptz,
  terms_version  text not null,
  payment_state  text not null default 'pending'
    check (payment_state in ('pending','paid','failed','expired','refunded','review')),
  payment_mode   text not null check (payment_mode in ('simulated','test','live')),
  card_id        uuid unique references cards.cards (id),
  paid_at        timestamptz,
  created_at     timestamptz not null default now()
);

create table cards.checkout_sessions (
  session_ref text primary key,
  order_id    uuid not null references cards.orders (id),
  url         text not null,
  state       text not null default 'open' check (state in ('open','complete','expired','failed')),
  created_at  timestamptz not null default now()
);
create index checkout_sessions_order_idx on cards.checkout_sessions (order_id);

-- Every successful payment seen, plus refund and dispute facts that may arrive before it.
create table cards.payments (
  payment_ref    text primary key,
  order_id       uuid references cards.orders (id),
  amount_cents   integer,
  role           text not null default 'unmatched' check (role in ('unmatched','fulfilled','extra','rejected')),
  refunded_cents integer not null default 0 check (refunded_cents >= 0),
  disputed       boolean not null default false,
  needs_review   boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index payments_one_fulfilment_idx on cards.payments (order_id) where role = 'fulfilled';

-- Immutable value history. Corrections are new rows that point at what they reverse.
create table cards.operations (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity unique,
  receipt       text not null unique,
  card_id       uuid not null references cards.cards (id),
  kind          text not null check (kind in ('issue','renew','visit','check_in','gift','reversal','adjustment','void')),
  unit          text not null check (unit in ('visit','eur_cent')),
  delta         integer not null,
  balance_after integer not null check (balance_after >= 0),
  booking_ref   text,
  sale_id       uuid references cards.desk_sales (id),
  order_id      uuid references cards.orders (id),
  external_ref  text,
  reverses_id   uuid unique references cards.operations (id),
  actor_kind    text not null check (actor_kind in ('staff','customer','system')),
  actor_id      text not null,
  reason        text,
  details       jsonb not null default '{}',
  created_at    timestamptz not null default now(),
  check ((kind = 'reversal') = (reverses_id is not null)),
  check (kind not in ('visit','gift') or delta < 0),
  check (kind <> 'check_in' or delta = 0)
);
create index operations_card_idx on cards.operations (card_id, seq desc);
create index operations_booking_idx on cards.operations (booking_ref) where booking_ref is not null;

create table cards.audit_log (
  id         bigint generated always as identity primary key,
  actor_kind text not null,
  actor_id   text not null,
  action     text not null,
  card_id    uuid references cards.cards (id),
  details    jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_card_idx on cards.audit_log (card_id, id desc);

create function cards.reject_change() returns trigger language plpgsql as $$
begin
  raise exception '% rows are immutable', tg_table_name using errcode = 'restrict_violation';
end $$;
create trigger operations_immutable before update or delete on cards.operations
  for each row execute function cards.reject_change();
create trigger audit_immutable before update or delete on cards.audit_log
  for each row execute function cards.reject_change();

-- Same key + same request returns the stored result. Same key + different request is refused.
create table cards.idempotency (
  scope       text not null,
  key         text not null,
  fingerprint bytea not null,
  result      jsonb,
  created_at  timestamptz not null default now(),
  primary key (scope, key)
);

-- A sale reference can back one card or one renewal, never both.
create table cards.sale_references (
  reference  text primary key,
  used_by    uuid not null references cards.staff (id),
  created_at timestamptz not null default now()
);

create table cards.gift_claims (
  id             uuid primary key default gen_random_uuid(),
  card_id        uuid not null references cards.cards (id),
  recipient_name  text not null,
  recipient_email text not null check (recipient_email = lower(recipient_email)),
  sender_name    text,
  message        text,
  design         text not null,
  token_digest   bytea unique,
  token_expires_at timestamptz,
  claimed_at     timestamptz,
  claimed_by     text,
  unique (card_id)
);

create table cards.batch_rows (
  batch_id     uuid not null references cards.batches (id),
  row_number   integer not null,
  recipient_name  text not null,
  recipient_email text not null,
  amount_cents integer not null check (amount_cents > 0),
  state        text not null default 'pending' check (state in ('pending','issued','failed')),
  card_id      uuid unique references cards.cards (id),
  error        text,
  primary key (batch_id, row_number),
  unique (batch_id, recipient_email)
);

create table cards.deliveries (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('membership_ready','buyer_receipt','gift','replacement','add_link')),
  card_id      uuid references cards.cards (id),
  order_id     uuid references cards.orders (id),
  dedupe_key   text not null unique,
  to_email     text not null,
  locale       text not null check (locale in ('lv','en')),
  scheduled_at timestamptz not null default now(),
  state        text not null default 'scheduled' check (state in ('scheduled','sent','failed','cancelled')),
  attempts     integer not null default 0,
  last_error   text,
  sent_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index deliveries_card_idx on cards.deliveries (card_id);

create table cards.wallet_passes (
  id             uuid primary key default gen_random_uuid(),
  card_id        uuid not null references cards.cards (id),
  credential_id  uuid not null references cards.credentials (id),
  provider       text not null check (provider in ('apple','google')),
  pass_type      text not null,
  serial         text not null,
  -- Apple only: the per-pass update secret, never the QR token.
  auth_digest    bytea,
  auth_sealed    text,
  update_tag     bigint not null default 0,
  -- Whole seconds, and always at least one later than before, so an HTTP date identifies one version.
  changed_at     timestamptz not null default date_trunc('second', now()),
  synced_tag     bigint not null default 0,
  sync_state     text not null default 'pending' check (sync_state in ('pending','synced','failed')),
  last_error     text,
  retired_at     timestamptz,
  created_at     timestamptz not null default now(),
  unique (provider, pass_type, serial),
  unique (credential_id, provider),
  check ((provider = 'apple') = (auth_digest is not null and auth_sealed is not null))
);
create index wallet_passes_card_idx on cards.wallet_passes (card_id);

-- The row lock is held until commit, so tags become visible in the order they were taken.
-- A plain sequence could let a device skip a pass whose transaction commits late.
create table cards.update_counter (
  only_row boolean primary key default true check (only_row),
  value    bigint not null
);
insert into cards.update_counter (value) values (0);

create table cards.apple_devices (
  device_digest bytea primary key,
  push_token_sealed text not null,
  updated_at    timestamptz not null default now()
);
create table cards.apple_registrations (
  device_digest bytea not null references cards.apple_devices (device_digest) on delete cascade,
  pass_id       uuid not null references cards.wallet_passes (id),
  notified_tag  bigint not null default 0,
  created_at    timestamptz not null default now(),
  primary key (device_digest, pass_id)
);
create index apple_registrations_pass_idx on cards.apple_registrations (pass_id);

create table cards.event_inbox (
  provider     text not null,
  event_id     text not null,
  type         text not null,
  object_ref   text,
  payload      jsonb not null,
  state        text not null default 'pending' check (state in ('pending','done','ignored','failed')),
  note         text,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  primary key (provider, event_id)
);

create table cards.outbox (
  id           bigint generated always as identity primary key,
  kind         text not null,
  dedupe_key   text unique,
  payload      jsonb not null,
  run_at       timestamptz not null default now(),
  attempts     integer not null default 0,
  locked_until timestamptz,
  done_at      timestamptz,
  failed_at    timestamptz,
  last_error   text,
  created_at   timestamptz not null default now()
);
create index outbox_due_idx on cards.outbox (run_at) where done_at is null and failed_at is null;

create table cards.rate_limits (
  bucket     text not null,
  window_start timestamptz not null,
  hits       integer not null default 1,
  primary key (bucket, window_start)
);
