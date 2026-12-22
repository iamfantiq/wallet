# Rollout

## Stages

Move on only when the stage before has run without open findings in `npm run reconcile`.

| Stage                        | Switches on                                                   | Done when                                                                                          |
| ---------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 0. Connect                   | none                                                          | The booking adapter passes the membership tests, and normal bookings and payments behave as before |
| 1. Internal test memberships | `FEATURE_CARDS`, `FEATURE_DESK_ISSUE`, `FEATURE_APPLE_WALLET` | The iPhone part of the checklist below is complete                                                 |
| 2. Staff pilot               | same                                                          | Reception has worked a week of real shifts and every deduction matches the booking system          |
| 3. Existing members opt in   | same, later `FEATURE_GOOGLE_WALLET`                           | Import dry run approved. Members choose to add their card. No bulk email                           |
| 4. Complimentary gift tests  | same, optionally `FEATURE_BATCH_ISSUE`                        | Claiming, using, reversing and replacing work on real phones                                       |
| 5. Paid gifts                | `FEATURE_GIFT_SALES`, `FEATURE_SCHEDULED_EMAIL`               | Operator approved terms, limits, tax treatment and account. Stripe test payments reconciled first  |

## What was tested, and how

| Area                                               | Evidence                                                         | Real service used   |
| -------------------------------------------------- | ---------------------------------------------------------------- | ------------------- |
| Rules, balances, races, reversals, claims, refunds | Automated tests on a real local PostgreSQL                       | No                  |
| Pages, scanner, phone sizes, accessibility rules   | Automated browser tests in Chromium with a video as camera       | No                  |
| Apple pass bundle and signature                    | Checked with OpenSSL, and one membership pass added to an iPhone | Yes, test pass type |
| Apple update service and push client               | Requests as Apple documents them, push to a local server         | **No**              |
| Google Wallet                                      | Objects checked against an in-memory stand-in                    | **No**              |
| Stripe                                             | Signed events and lookups against a local server                 | **No**              |
| Email                                              | Local sink only                                                  | **No**              |
| Booking system                                     | Local stand-in                                                   | **No**              |

A pass with a test signature does not prove that Apple Wallet accepts it.

**First real device test, 22 December 2026, reported by the operator on the hosted test site:** one membership pass, signed
with a real Apple certificate for the test type `pass.lv.proballer.test`, was added to an iPhone, and a visit was deducted
with the scanner. Phone model and iOS version were not recorded. Not yet tried: gift passes, automatic updates, Apple Watch,
Android and everything else in the checklist.

## The 24 acceptance scenarios

Test names start with the scenario number. `D` is `tests/db`, `U` is `tests/unit`, `B` is `tests/e2e`.

| Scenarios                    | Where                                               |
| ---------------------------- | --------------------------------------------------- |
| 01 to 07, 09 to 12, 20 to 22 | D `membership.test.ts`                              |
| 07, 08, 13 to 17, 19, 21, 24 | D `gifts.test.ts`                                   |
| 16                           | also U `lib.test.ts`                                |
| 12, 18, 19                   | D `wallets.test.ts`                                 |
| 03 to 06, 12, 20 to 22       | also B `desk.spec.ts`, `cards.spec.ts`              |
| 08, 13, 16                   | also B `gifts.spec.ts`                              |
| 23                           | B `layout.spec.ts` at 320, 390, 768 and 1280 pixels |

Scenario 22 was checked against the local stand-in only. ProBaller's own booking tests have to be run after connecting it.

## Release checklist

Only the first device test above has been done, and none of these lines is complete yet. Write the date, device and tester next to each line.

**iPhone, with the real certificate**

- [ ] A membership and a gift install from the card page in Safari and from the email
- [ ] Latvian letters, a long name and the balance are readable, and the QR code scans from the screen
- [ ] The card is reachable from the lock screen where that is enabled
- [ ] The card shows on Apple Watch, if one is available
- [ ] After a deduction the card on the phone changes by itself
- [ ] Delete and add the card again: same number, same balance
- [ ] Removing the card from one of two phones leaves the other one updating
- [ ] After **Aizstāt QR kodu** the old card shows no code and the old code is refused

**Scanner**

- [ ] Safari on iPhone and Chrome on Android open the rear camera and read a phone screen at the desk's lighting
- [ ] Turning on airplane mode during a confirmation ends in one deduction at most

**Android**

- [ ] A Google test account saves a membership and a gift
- [ ] The object changes after a deduction, and is retired after a replacement

**Payments, in Stripe test mode**

- [ ] Card payment, webhook, receipt and gift email arrive, and the totals match Stripe
- [ ] Cancelled, failed and expired checkouts create no gift
- [ ] Full refund, partial refund and a test dispute end as described in the operator guide
- [ ] A gift scheduled for the next day arrives at the right time in Riga

**Operations**

- [ ] Backup and restore, including the encryption key, tried once
- [ ] Alerts from health and reconcile reach a person
- [ ] A person fluent in Latvian has read every page and email

## Rollback

Switch off, do not delete.

| Goal                         | Action                                                        | What stays                                                         |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| Stop selling                 | `FEATURE_GIFT_SALES=false`                                    | All gifts, claims and balances work                                |
| Stop using cards at the desk | `CARDS_REDEMPTION_PAUSED=true`                                | Customers see cards and balances                                   |
| Stop a wallet provider       | `FEATURE_APPLE_WALLET=false` or `FEATURE_GOOGLE_WALLET=false` | Web cards work. Installed passes stop updating                     |
| Hide everything              | `FEATURE_CARDS=false`                                         | All records stay. Memberships work in the booking system as before |

Before hiding everything, keep a way to use gifts that were already sold: stopping sales is not the same as refusing
credit people paid for.

Going back to an older version of the code is safe, because the migration only adds the `cards` schema.
`npm run db:rollback` removes the schema only while it is empty. With any card or order it refuses to run.
