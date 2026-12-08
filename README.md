# Fena Orders module

The Orders module of an e-commerce app, built for the Fena full-stack assessment: order creation
with server-side pricing, simulated payments, expiry of unpaid orders after 10 minutes,
confirmation emails with retries, full refunds, and an order management UI. It runs locally and is
designed to run as several API and worker instances.

- [Decisions](docs/DECISIONS.md): business rules and technical choices, with rejected options
- [Architecture](docs/ARCHITECTURE.md): components, diagram, how each hard requirement is met
- [Production readiness](docs/PRODUCTION_READINESS.md): what is still needed before production
- [AI usage](docs/AI_USAGE.md)

## Prerequisites

- Node.js 22 or newer, with npm
- Docker with Compose. PostgreSQL 16 runs on host port 5433, so a local Postgres on 5432 is not
  affected.

## Setup and run

```sh
docker compose up -d --wait     # PostgreSQL
npm install
npm run db:migrate
npm run db:seed                 # safe to re-run; never overwrites existing rows
npm run dev                     # API :3000, worker, web :5173
```

Open http://localhost:5173 and continue as one of the demo customers below. Stop with Ctrl+C.

Every setting has a default. To change one, copy `.env.example` to `.env` in the repository root;
the file documents each setting.

## Demo customers

There are no passwords: an email identifies the customer.

| Email                      | Country / currency | Coupons                                                                                 |
| -------------------------- | ------------------ | --------------------------------------------------------------------------------------- |
| `alice@example.com`        | GB / GBP           | `WELCOME10` (10 % off everything), `SOFA15` (15 % off furniture), `OLDTECH20` (expired) |
| `brian.oneill@example.ie`  | IE / EUR           | `TECH12` (12.5 % off electronics), `WELCOME10` (expired)                                |
| `Chloe.Dubois@Example.com` | GB / EUR           | none                                                                                    |
| `dara@example.ie`          | IE / GBP           | `FREEBIE` (100 % off)                                                                   |

The catalogue has a product with one unit left (Brass Floor Lamp), one out of stock that can be
backordered, one that cannot, and products priced in only one currency. Coupons are single use.
`npm run db:reset` restores the seed data.

## Things to try

- **Pay, decline, cancel, refund** from the order page. It updates itself while a payment window,
  email or refund is in progress.
- **Expiry.** Set `ORDER_TTL_SECONDS=60` in `.env`, restart `npm run dev`, place an order and
  wait. The worker expires it and releases its stock with the browser closed; an open order page
  switches to expired on its own.
- **Email retries.** Set `EMAIL_FAILURE_RATE=0.7` in `.env` and restart. After paying, the order
  page shows failed attempts and the next retry, then "sent". After `EMAIL_MAX_ATTEMPTS` the email
  is marked failed and can be resent. The order stays paid throughout.
- **Several instances.** `npm run dev:multi` runs two APIs (:3000 and :3001), two workers and the
  web app (connected to :3000). The same order request sent to both APIs with one
  `Idempotency-Key` creates one order; the second answer carries `idempotent-replayed: true`
  (bash or Git Bash):

  ```sh
  BODY='{"email":"alice@example.com","items":[{"productId":"prod_cable","quantity":1}],"expectedTotalMinor":400}'
  curl -s -X POST http://127.0.0.1:3000/orders -H 'content-type: application/json' -H 'idempotency-key: demo-key-0001' -d "$BODY"
  curl -si -X POST http://127.0.0.1:3001/orders -H 'content-type: application/json' -H 'idempotency-key: demo-key-0001' -d "$BODY"
  ```

  In the worker logs, each order is expired, emailed or refunded by exactly one worker.

## Tests and checks

| Command                                                       | What it does                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                    | All tests. API tests use real Postgres (database `fena_test`, created automatically; the container must be running) |
| `npm run typecheck` / `npm run lint` / `npm run format:check` | Static checks                                                                                                       |
| `npm run db:reset`                                            | Drop everything, migrate and seed again                                                                             |

The API tests cover each hard requirement: concurrent orders for the last unit, payment racing
expiry (including a payment that waits on a lock past the deadline), idempotent create and pay,
expiry by the worker alone, email failures and retries, worker crashes and lease takeover, and two
API instances on separate connection pools.

## API

JSON throughout. Errors are `{ "error": { "code", "message", "details"? } }`. Routes marked "key"
require an `Idempotency-Key` header.

| Route                                        | Purpose                                                              |
| -------------------------------------------- | -------------------------------------------------------------------- |
| `GET /customers/me?email=`                   | Customer profile, counters and available coupons                     |
| `GET /products?currency=`                    | Catalogue in one currency, with availability                         |
| `POST /quotes`                               | Price a cart (with an optional coupon) without creating anything     |
| `POST /orders` (key)                         | Create an order at the quoted total; reserves stock                  |
| `GET /orders?email=&cursor=`                 | The customer's orders, newest first, paginated                       |
| `GET /orders/:id`                            | Order with lines, payment attempts, email and refund status, actions |
| `POST /orders/:id/payment-attempts` (key)    | Simulated payment, `{ "outcome": "succeeded" \| "declined" }`        |
| `POST /orders/:id/cancel`                    | Cancel an unpaid order                                               |
| `POST /orders/:id/refund` (key)              | Full refund of a paid order, processed in the background             |
| `POST /orders/:id/confirmation-email/resend` | Queue a failed confirmation email again                              |
| `GET /health`                                | 200 when the database is reachable, otherwise 503                    |

## Screenshots

| Checkout with a category coupon            | Order awaiting payment                                           |
| ------------------------------------------ | ---------------------------------------------------------------- |
| ![Checkout](docs/screenshots/checkout.png) | ![Awaiting payment](docs/screenshots/order-awaiting-payment.png) |

| Paid order with the delivered email                  | Checkout on a phone (375 px)                             |
| ---------------------------------------------------- | -------------------------------------------------------- |
| ![Paid order](docs/screenshots/order-paid-email.png) | ![Mobile checkout](docs/screenshots/mobile-checkout.png) |

## Layout

```
apps/api         API (src/server.ts) and worker (src/worker.ts), one codebase
apps/web         React frontend
packages/shared  Pricing and the request and response schemas used by API and web
seed/            Seed data
scripts/         dev-multi.mjs: several instances locally
docs/            Decisions, architecture, production readiness, screenshots
```
