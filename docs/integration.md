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

Colours, font and logo follow proballer.lv as seen in December 2026: background `#212121`, lime `#c8f902`, the Sora font
and the white logo. The values sit at the top of `src/app/globals.css`, card colours in `src/lib/themes.ts`. The pass
images are made from the site's logo and app icon with `npm run assets`.

The public site is a Next.js App Router project with pages under `[locale]`, like this module, so the pages can move there
without a framework change. Its source code and booking database were not available.

## Business rules

### Confirmed on proballer.lv

| Topic              | Published rule                                                                                                           | Behaviour here                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Catalogue          | Base M €120, 8 × 1 h, M court, 60 days. Base XL €175, 8 × 1 h, XL court, 60 days. Pro €300, 20 × 1.5 h, M court, 90 days | The same, in the local stand-in only                                                                             |
| Pro on an XL court | Possible if the court is available                                                                                       | Needs the booking to be marked as offered. Otherwise a manager decides                                           |
| Personal use       | Only the named person may use it. Friends on the court cost nothing extra                                                | Staff confirm the person. One visit per booking                                                                  |
| Group training     | Counts as €15, the member can pay the difference                                                                         | Not settled automatically: it is not published how visits are counted. Staff see the €15 rule and call a manager |
| 3x3 court          | Sold separately, not part of any membership                                                                              | A membership is refused, a gift can pay                                                                          |
| Cancellation       | Free up to 24 hours before, 50% of the price up to 2 hours before, otherwise 100%                                        | Left to the booking system. It is not published whether a visit is returned                                      |

### Assumptions to confirm

| Topic           | Current behaviour                                                                             |
| --------------- | --------------------------------------------------------------------------------------------- |
| Validity        | The first day counts, so a 60-day card started on 1 March is valid through 29 April           |
| Check-in        | Only for bookings on the same day in Riga                                                     |
| Shorter booking | A 60-minute booking uses one full Pro visit                                                   |
| Unused visits   | Stay with the old period after a renewal                                                      |
| Early renewal   | Refused while periods overlap. `RENEW_WHEN_EXHAUSTED=true` allows it once all visits are used |
| Gift limits     | €10 to €500 in whole euros, no expiry. The operator must approve these and the terms          |
