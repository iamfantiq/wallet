# Setup

Every switch is off by default. The server refuses to start when a switch is on and one of its settings is missing, and
names the setting. All settings with short notes are in `.env.example`. Keep real values in the hosting platform's secret
store, never in the repository or in a chat.

## Hosted test site

The test inbox at `/dev/mail` shows every sign-in code, so a hosted test site must be closed to strangers. Set
`SITE_PASSWORD` (at least 12 characters). The browser asks for it once, and any user name works. Apple Wallet, Stripe and the
scheduler are let through to their own routes only, where they have to authenticate themselves. A sign-in in front of the
whole site, such as Vercel's, blocks those callers too, so cards in Wallet would not update.

## Base settings

| Setting                                    | Value                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `APP_ENV`                                  | `staging` or `production`                                                          |
| `APP_BASE_URL`                             | Public HTTPS address without a trailing slash                                      |
| `DATABASE_URL`                             | PostgreSQL 16, the same database as the booking system                             |
| `CARDS_ENCRYPTION_KEY`, `CARDS_DIGEST_KEY` | Two different keys, each from the command below                                    |
| `RESERVATIONS_ADAPTER`                     | The real adapter's name. `fixture` is allowed in staging and refused in production |

```bash
openssl rand -base64 32
```

Back up the encryption key separately from the database. Without it, no issued QR code can be shown again.

Create the tables:

```bash
npm run db:migrate
```

Add the first manager, then the desk:

```bash
npm run staff -- add --email <email> --name "<name>" --role manager --grant cards.adjust,cards.refund
```

```bash
npm run staff -- add --email <email> --name "<name>" --role reception
```

## Apple Wallet

You need an Apple Developer Program membership held by the company that runs the arena. The website names SIA RMF as the
operator.

1. In **Certificates, Identifiers & Profiles**, open **Identifiers** and register two **Pass Type IDs**, for example
   `pass.lv.proballer.member` and `pass.lv.proballer.gift`. Use separate ones for staging, for example with `.test` at
   the end.
2. On a trusted computer, create a private key and a signing request for each one. The key never leaves your secret store.

   ```bash
   openssl req -new -newkey rsa:2048 -nodes -keyout member-key.pem -out member.csr -subj "/CN=ProBaller member passes"
   ```

3. Open the Pass Type ID, choose **Create Certificate**, upload the `.csr` and download the `.cer`. Convert it:

   ```bash
   openssl x509 -inform DER -in pass.cer -out member-cert.pem
   ```

4. See which Apple intermediate signed it and when it expires:

   ```bash
   openssl x509 -in member-cert.pem -noout -issuer -enddate
   ```

   Download that exact "Worldwide Developer Relations" certificate from Apple's certificate authority page (the issuer
   line shows its generation, such as G4) and convert it:

   ```bash
   openssl x509 -inform DER -in AppleWWDRCAG4.cer -out wwdr.pem
   ```

5. Repeat steps 2 and 3 for the gift type.
6. Set `APPLE_TEAM_ID`, `APPLE_PASS_TYPE_MEMBER`, `APPLE_PASS_TYPE_GIFT`, `APPLE_WWDR_CERT`, `APPLE_MEMBER_CERT`,
   `APPLE_MEMBER_KEY`, `APPLE_GIFT_CERT` and `APPLE_GIFT_KEY`. A value is the PEM text or `file:/absolute/path`. Then set
   `APPLE_SIGNING_MODE=live` and `FEATURE_APPLE_WALLET=true`.
7. Set `APPLE_APNS_ENABLED=true` to push updates. Apple sends pass updates only through its production push service, also
   for staging passes. The server needs outgoing HTTP/2 to `api.push.apple.com:443`.
8. Put Apple's badge files in `public/badges` (see the note there).

`APP_BASE_URL` goes into every pass as its update address. Changing it later breaks updates for passes already installed.

### Certificate rotation

The overview page and `/api/internal/health` show the days left. Health turns bad at 30 days.

1. Create a new key and certificate for the **same** Pass Type ID.
2. Replace the certificate and key in the secret store together and restart.
3. Download a pass on a test iPhone, then change its balance and check that it updates.
4. Revoke the old certificate only after that.

If a key leaked, revoke first and accept that passes cannot be created or updated until step 3 is done. Balances and web
cards are not affected.

## Google Wallet

1. Create a Google Wallet issuer account in the Google Pay & Wallet Console and note the issuer ID.
2. In a Google Cloud project, enable the **Google Wallet API** and create a service account with a key.
3. In the console, invite the service account's email as a user who may manage passes.
4. New issuers start in demo mode. Add the Google accounts that may save test cards, and request publishing access before
   launch.
5. Set `GOOGLE_ISSUER_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_KEY` (the `private_key` from the JSON
   file) and `FEATURE_GOOGLE_WALLET=true`. Use another `GOOGLE_CLASS_SUFFIX` per environment.
6. Put Google's button files in `public/badges`.

Field names, the gym membership type and the review status were checked against Google's reference in December 2026. No call
to Google has been made yet, so save one membership and one gift with a test account first.

## Stripe

Use the Stripe account of the company that sells ProBaller gifts. The website names SIA RMF. Confirm with accounting that
this is the right account, and do not borrow one from another business.

1. Stay in test mode. Create a restricted key that may write Checkout Sessions and read PaymentIntents and Charges.
2. Add a webhook endpoint `https://<your address>/api/webhooks/stripe` with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`,
   `charge.dispute.created`, `charge.dispute.closed`.
3. Set `PAYMENTS_PROVIDER=stripe`, `STRIPE_MODE=test`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
4. Set the approved terms: `GIFT_TERMS_VERSION` and `GIFT_TERMS_URL`. Change the version whenever the text changes.
5. Check `GIFT_PRESETS_CENTS`, `GIFT_MIN_CENTS`, `GIFT_MAX_CENTS`, `GIFT_STEP_CENTS` and `GIFT_VALID_DAYS`, then set
   `FEATURE_GIFT_SALES=true` and, for later delivery, `FEATURE_SCHEDULED_EMAIL=true`.

Live keys are refused unless `APP_ENV=production` and `STRIPE_MODE=live`.

## Email

Set `MAIL_PROVIDER=smtp`, `SMTP_URL` (`smtps://user:password@host:465`) and `MAIL_FROM`. The sender's domain needs SPF,
DKIM and DMARC. Turn off click and open tracking for these messages: a tracking service would rewrite the gift link and
receive its secret.

## Scheduled jobs

Work runs right after each request. Something must also run the queue every minute for scheduled gifts and retries.
Either keep one worker running:

```bash
npm run worker
```

Or call this address every minute with the header `Authorization: Bearer <JOB_RUNNER_SECRET>`:
`POST https://<your address>/api/internal/jobs`. Running both is safe.

## Monitoring

| Check                                           | How often | Alert when      |
| ----------------------------------------------- | --------- | --------------- |
| `GET /api/internal/health` with the same header | 5 minutes | `ok` is false   |
| `npm run reconcile`                             | daily     | it exits with 1 |

Both return counts and public numbers only. `reconcile` reports and never changes anything.

## Existing memberships

Prepare a text file with one membership reference per line. The first command only counts, the second creates cards. No
visits are added and no emails are sent.

```bash
npm run import:memberships -- memberships.txt
```

```bash
npm run import:memberships -- memberships.txt --apply
```

## Proxy, logs and retention

- The proxy or host must set `x-real-ip` itself and drop the value a client sends. Rate limits depend on it.
- Do not cache anything from this module except `/_next/static` and `/badges`.
- Do not log request or response bodies, or the headers `Authorization` and `Cookie`. Remove device identifiers from
  paths under `/api/wallet/apple/v1/devices/`.
- Load no analytics, session recording or third-party scripts on these pages. The security headers in `next.config.ts`
  block them.
- To rotate the encryption key, set a new `CARDS_ENCRYPTION_KEY` with a new `CARDS_ENCRYPTION_KEY_ID`, and put the old
  pair in `CARDS_ENCRYPTION_KEY_PREVIOUS`. Values already stored are not re-encrypted, so the old key must stay.
- Nothing is deleted automatically. The company must decide how long to keep personal data in `orders`, `gift_claims` and
  `deliveries`. Used or expired rows in `login_codes`, `owner_codes` and `rate_limits` can be deleted at any time.
