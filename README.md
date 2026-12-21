# ProBaller Arena digital cards

Membership cards and gift cards for Apple Wallet, Google Wallet and the web, with a phone scanner for reception.

**Status: not ready for production.** This repository was empty when the work began, so the module runs against a
local stand-in for the ProBaller booking system. Real memberships and bookings need the adapter described in
[docs/integration.md](docs/integration.md). Until it exists, nothing real can be issued or deducted.

## Start locally

You need Node.js 20.19 or newer and PostgreSQL 16. Run each command from the repository folder.

```bash
npm ci
```

```bash
docker compose up -d
```

Skip Docker if you already run PostgreSQL. Then create a role `cards` with password `cards` that may create databases,
and a database `cards_dev`.

```bash
npm run setup:local
```

This writes `.env.local` with new keys and self-signed **test** certificates. It never overwrites an existing file.

```bash
npm run db:migrate
```

```bash
npm run db:seed
```

```bash
npm run dev
```

In a second terminal, start the queue for scheduled gifts and retries:

```bash
npm run worker
```

| Page                               | Path                                 | Sign in as                                  |
| ---------------------------------- | ------------------------------------ | ------------------------------------------- |
| My cards                           | http://localhost:3100/lv/cards       | `anna@example.test` or `janis@example.test` |
| Buy a gift                         | http://localhost:3100/lv/gifts       | not needed                                  |
| Claim a gift                       | the link in the gift email           | the recipient's email                       |
| Scanner                            | http://localhost:3100/lv/admin/scan  | `reception@example.test`                    |
| Cards, issue, bulk gifts, overview | http://localhost:3100/lv/admin/cards | `manager@example.test`                      |
| Emails that would have been sent   | http://localhost:3100/dev/mail       | local only                                  |

Use `/en/` instead of `/lv/` for English. Sign-in codes appear on the local mail page.

## Checks

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm run format:check
```

```bash
npm test
```

```bash
npm run build
```

```bash
npm run test:e2e
```

`npm test` needs the local PostgreSQL and creates its own `cards_test_*` databases. `npm run test:e2e` drives the
production build in Chromium, with a video of a real QR code as the camera, and recreates the database `cards_e2e`.
On a new computer run `npx playwright install chromium` once; the camera test also needs `ffmpeg`.

## Documents

| Document                                 | For                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| [Operator guide](docs/operator-guide.md) | Reception and managers: the five-minute walkthrough, daily work, emergencies |
| [Setup](docs/setup.md)                   | Apple, Google, Stripe, email, jobs, keys and monitoring, step by step        |
| [Rollout](docs/rollout.md)               | Stages, what was tested and what was not, release checklist, rollback        |
| [Integration](docs/integration.md)       | Connecting the real booking system and website                               |
| [API](docs/api.md)                       | Routes, permissions, error codes and examples                                |

## Where things are

| Path                                    | Contents                                                     |
| --------------------------------------- | ------------------------------------------------------------ |
| `src/server/cards`                      | Rules: issue, use, reverse, claim, renew, replace, reports   |
| `src/server/ports`                      | Contracts for the booking system and payments                |
| `src/server/providers`                  | Apple, Google, Stripe, email                                 |
| `src/server/fixture`                    | Local stand-in for the booking system. Refused in production |
| `src/app`, `src/components`, `src/i18n` | Pages, components, Latvian and English texts                 |
| `db/migrations`                         | The `cards` schema, up and down                              |
