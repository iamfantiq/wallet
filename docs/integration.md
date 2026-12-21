# Connecting the booking system

The booking system stays the only owner of customers, memberships, visit balances and bookings. This module never keeps
its own copy of a visit balance. Gift balances have no other owner, so they live here.

## What to build

1. Implement the `Reservations` interface in `src/server/ports/reservations.ts`. The reference is
   `src/server/fixture/reservations.ts`.
2. Register it in `src/server/reservations.ts` and add its name to `RESERVATIONS_ADAPTER` in `src/config/env.ts`.
3. Run the tests in `tests/db/membership.test.ts` against it. They describe the behaviour below.

`RESERVATIONS_ADAPTER=disabled` is the default. Every operation that needs the booking system then fails with
`INTEGRATION_UNAVAILABLE` and changes nothing.

## Rules an adapter must keep

| Method                              | Rule                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| all changes                         | Use the transaction you are given. The debit, booking, history and receipt must commit together                      |
| `membership`, `booking` with `lock` | Lock the row until the transaction ends, then read it                                                                |
| `useVisit`                          | One live use per booking, whichever path made it. Back this with a unique index on the booking reference             |
| `restoreVisit`                      | Return a visit once. Answer `restored: false` when a cancellation already returned it                                |
| `addPayment`                        | Unique on `settlementRef`. A partly paid booking stays unpaid by the exact rest                                      |
| `ensureCustomer`                    | Called after the email address was verified, or by authorised staff. Returns the existing customer when there is one |
| `endsAt`                            | Exclusive: the midnight in Riga after the last valid day                                                             |

Lock order everywhere is card, membership, booking. If your code locks a booking before a membership, change one side
first, otherwise the two can deadlock.

**If the booking system has its own database**, one transaction cannot cover both. The adapter must then call an
idempotent operation with the same reference, record the uncertain result, and look it up before retrying. The current
code assumes one PostgreSQL database. Do not connect a remote service without adding that step.

## Calls the booking system makes

Both are in `src/server/cards/issue.ts` and take your open transaction.

| When                                                                                    | Call                                                                                                                               |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A membership purchase is confirmed                                                      | `ensureMembershipCard(tx, membershipRef, 'lv')`. Safe to repeat. Then link the confirmation page and email to `/lv/cards/{cardId}` |
| A visit is used, returned or corrected, or a membership is renewed, outside this module | `membershipChanged(tx, membershipRef)`. Without it, phones keep showing the old number until the next change                       |

## Sign-in

`src/server/auth/sessions.ts` has its own email-code sign-in for customers and staff. If ProBaller already has accounts,
replace `customerSession` and `staffSession` with functions that read the existing session and return the same shape.
Everything else depends only on those two.

## Payments

Gift events are recognised by `metadata.kind = proballer_gift`. All others are acknowledged and ignored, so existing
booking payments are not affected. If a Stripe webhook route already exists, keep it and pass gift events to
`acceptPaymentEvent`.

## Look and feel

The ProBaller site could not be opened while this was built. Colours and font sit at the top of `src/app/globals.css`.
Card colours are in `src/lib/themes.ts`. The pass images in `assets/pass` are placeholders: replace them with the real
logo at the same sizes.

## Assumptions to confirm

These came from the brief or were chosen because nothing else was available.

| Topic              | Current behaviour                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Catalogue          | Base M €120, 8 × 60 min, M court, 60 days. Base XL €175, 8 × 60 min, XL court, 60 days. Pro €300, 20 × 90 min, M or XL, 90 days |
| Validity           | The first day counts, so a 60-day card started on 1 March is valid through 29 April                                             |
| Check-in           | Only for bookings on the same day in Riga                                                                                       |
| Shorter booking    | A 60-minute booking uses one full Pro visit                                                                                     |
| Pro on an XL court | Needs the booking to be marked as offered. Otherwise a manager decides                                                          |
| Group training     | Never settled automatically, because its credit and surcharge rules are not known here                                          |
| Unused visits      | Stay with the old period after a renewal                                                                                        |
| Early renewal      | Refused while periods overlap. `RENEW_WHEN_EXHAUSTED=true` allows it once all visits are used                                   |
| Gift limits        | €10 to €500 in whole euros, no expiry. The operator must approve these and the terms                                            |
