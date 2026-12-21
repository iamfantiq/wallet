# API

All routes answer JSON, except where noted, with `Cache-Control: private, no-store`. Changes need
`Content-Type: application/json` when they have a body, and an `Origin` equal to `APP_BASE_URL`. Routes marked **K** also
need an `Idempotency-Key` header (16 to 80 letters, digits, `-` or `_`). The same key with the same input returns the
first result. The same key with other input is refused.

## Customer

| Route                                                                          | Purpose                                      |
| ------------------------------------------------------------------------------ | -------------------------------------------- |
| `POST /api/auth/customer/code`, `POST` and `DELETE /api/auth/customer/session` | Email code, sign in, sign out                |
| `GET /api/me/cards`, `GET /api/me/cards/{id}`                                  | Own cards, one card with activity            |
| `GET /api/me/cards/{id}/apple.pkpass`                                          | Signed pass, `application/vnd.apple.pkpass`  |
| `POST /api/me/cards/{id}/google-save`                                          | `{ url }` to add the card to Google Wallet   |
| `GET /api/me/cards/{id}/qr`                                                    | QR code, `image/png`                         |
| `POST /api/me/cards/{id}/owner-code`                                           | One-time code for reception, 3 minutes       |
| `POST /api/me/cards/{id}/report-lost`                                          | Suspends the card                            |
| `POST /api/me/cards/{id}/send-link` **K**                                      | Emails the card link to the verified address |

## Gifts

| Route                            | Purpose                                                     |
| -------------------------------- | ----------------------------------------------------------- |
| `POST /api/gifts/delivery-time`  | Checks a chosen time in Riga                                |
| `POST /api/gifts/checkout` **K** | Creates one order and returns `{ orderId, url }`            |
| `GET /api/gifts/orders/{id}`     | Status, for the browser that ordered or the signed-in buyer |
| `POST /api/gifts/claim/open`     | Shows the gift behind a link. Changes nothing               |
| `POST /api/gifts/claim`          | Accepts it for the signed-in recipient                      |
| `POST /api/gifts/claim/renew`    | Sends a new link to the recipient                           |

## Staff

| Route                                                                      | Permission                                                        |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `GET /api/admin/cards?q=&type=&status=&page=`, `GET /api/admin/cards/{id}` | `cards.view`                                                      |
| `POST /api/admin/cards/inspect`, `POST /api/admin/cards/prepare`           | `cards.redeem`                                                    |
| `POST /api/admin/cards/redeem` **K**                                       | `cards.redeem`                                                    |
| `GET /api/admin/card-operations/{key}`                                     | `cards.redeem`. `{key}` is the idempotency key of the redeem call |
| `POST /api/admin/desk-sales` **K**                                         | `cards.redeem`                                                    |
| `GET /api/admin/cards/issue?q=`, `POST /api/admin/cards/issue` **K**       | `cards.issue`, free cards also `cards.complimentary`              |
| `POST /api/admin/cards/batch` **K**                                        | `cards.batch`                                                     |
| `POST /api/admin/cards/{id}/suspend`, `/resume` **K**                      | `cards.suspend`, refund and dispute holds `cards.refund`          |
| `POST /api/admin/cards/{id}/replace`, `/renew`, `/resend`, `/adjust` **K** | `cards.replace`, `cards.renew`, `cards.resend`, `cards.adjust`    |
| `POST /api/admin/cards/{id}/owner-code`, `/retry`                          | `cards.redeem`, `cards.resend`                                    |
| `POST /api/admin/card-operations/{operationId}/reverse` **K**              | `cards.reverse`                                                   |
| `GET /api/admin/reports`, `/reports/export`                                | `cards.reports`, `cards.export`                                   |

Reception has `cards.view` and `cards.redeem`. Managers have all others except `cards.adjust`, `cards.batch`,
`cards.refund` and `cards.export`, which are granted per person.

## Machines

| Route                                                          | Authentication                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `POST /api/webhooks/stripe`                                    | Stripe signature over the raw body                                              |
| `/api/wallet/apple/v1/...`                                     | Apple's web service, `Authorization: ApplePass <token>` where Apple requires it |
| `GET` or `POST /api/internal/jobs`, `GET /api/internal/health` | `Authorization: Bearer <JOB_RUNNER_SECRET>`                                     |

## Example: one visit

`POST /api/admin/cards/prepare`

```json
{ "source": { "qr": "PBCARD1:<token>" }, "target": { "bookingRef": "B-1001" }, "owner": { "personMatches": true } }
```

```json
{
  "confirmationId": "5f0c…",
  "expiresAt": "2027-01-12T16:03:00.000Z",
  "action": "visit",
  "unit": "visit",
  "before": 8,
  "after": 7,
  "amountCents": null,
  "stillDueCents": 0
}
```

`POST /api/admin/cards/redeem` with an `Idempotency-Key`

```json
{ "confirmationId": "5f0c…" }
```

```json
{
  "state": "APPLIED",
  "receipt": {
    "receipt": "R-00000042",
    "cardNumber": "PB-000127-1",
    "action": "visit",
    "before": 8,
    "after": 7,
    "bookingRef": "B-1001",
    "stillDueCents": 0
  }
}
```

A repeated call returns the same receipt with `"state": "ALREADY_APPLIED"`.

## Errors

`{ "error": "STALE_CONFIRMATION", "details": { "left": 6 } }`. The full list with HTTP statuses is in `src/lib/errors.ts`.

| Status   | Codes                                                                                                                                                                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400      | `BAD_REQUEST`, `INVALID_TIME`, `AMBIGUOUS_TIME`                                                                                                                                                                                                                                                                                                                     |
| 401, 403 | `NOT_SIGNED_IN`, `FORBIDDEN`, `CROSS_SITE`, `OWNER_CHECK_REQUIRED`, `WRONG_ACCOUNT`                                                                                                                                                                                                                                                                                 |
| 404      | `NOT_FOUND`, `UNKNOWN_CODE`, `FEATURE_DISABLED`. Someone else's card is always `NOT_FOUND`                                                                                                                                                                                                                                                                          |
| 409      | `STALE_CONFIRMATION`, `INSUFFICIENT_BALANCE`, `AMOUNT_TOO_HIGH`, `EXPIRED`, `NOT_STARTED`, `FROZEN`, `REVOKED`, `VOID`, `UNCLAIMED`, `WRONG_COURT`, `WRONG_DURATION`, `WRONG_MEMBER`, `WRONG_VENUE`, `NEEDS_REVIEW`, `ALREADY_CHECKED_IN`, `ALREADY_CLAIMED`, `ALREADY_ISSUED`, `ALREADY_REVERSED`, `OVERLAPPING_PERIOD`, `IDEMPOTENCY_MISMATCH`, `NOT_ALLOWED_NOW` |
| 410, 429 | `LINK_EXPIRED`, `RATE_LIMITED`                                                                                                                                                                                                                                                                                                                                      |
| 500, 503 | `INTERNAL`, `PROVIDER_PENDING`, `INTEGRATION_UNAVAILABLE`, `REDEMPTION_PAUSED`                                                                                                                                                                                                                                                                                      |
