# Decisions

What was chosen, why, and what was rejected. The assessment brief fixes the stack family (Node.js
and TypeScript, React), simulated payments, emails and refunds, GB and IE delivery with standard
VAT, a 10-minute payment window, full refunds only, and a design for several instances. Everything
below is a decision within those limits.

## Assumptions

- **Seed data is ours.** None was supplied. `seed/customers.json` and `seed/products.json` follow
  the customer and product shapes in the brief; each row exists to exercise an edge case:

  | Row                      | Exercises                                                                                     |
  | ------------------------ | --------------------------------------------------------------------------------------------- |
  | `cus_alice` GB/GBP       | general coupon, furniture coupon, expired coupon, non-zero counters                           |
  | `cus_brian` IE/EUR       | 23 % VAT, a 12.5 % coupon, the same code as Alice but expired here (coupons are per customer) |
  | `cus_chloe` GB/EUR       | currency not matching the country; mixed-case email                                           |
  | `cus_dara` IE/GBP        | the other mismatch; a 100 % coupon                                                            |
  | `prod_lamp`              | stock 1, for oversell under concurrency                                                       |
  | `prod_headphones`        | stock 0 with backorders allowed                                                               |
  | `prod_monitor`           | stock 0, backorders not allowed                                                               |
  | `prod_cable`             | odd minor amounts (333 / 389), for rounding                                                   |
  | `prod_giftwrap`          | no category, so never covered by a category coupon                                            |
  | `prod_mug`, `prod_chair` | priced in GBP only / EUR only                                                                 |

- **Money** is integer minor units everywhere. VAT rates and discounts are integer basis points
  (12.5 % = 1250). No floats in pricing.
- **Customers and products exist already;** managing them, authentication and partial refunds are
  out of scope.

## Technology

| Area            | Chosen                                                    | Why                                                                                                                                                    | Rejected                                                                                                                                                                                               |
| --------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend         | Fastify                                                   | Typed routes, light, good error-handling hooks                                                                                                         | Express 5 (more hand wiring), NestJS (structure not needed for one module)                                                                                                                             |
| Database        | PostgreSQL 16 (Docker)                                    | Transactions, row locks, `SKIP LOCKED`, partial unique indexes give the concurrency guarantees natively                                                | SQLite (single writer, multi-instance unprovable), MongoDB (weaker constraints, replica set for transactions)                                                                                          |
| Data access     | Kysely                                                    | Typed SQL; locks and conditional updates stay visible in the code; migrations are plain TypeScript                                                     | Prisma (critical paths drop to raw SQL anyway), Drizzle (noisier generated migrations)                                                                                                                 |
| Contracts       | zod in `packages/shared`                                  | One definition for API validation and web types                                                                                                        | JSON schema with hand-copied types                                                                                                                                                                     |
| Tests           | Vitest against real Postgres (`fena_test`)                | Concurrency can only be tested against the real database                                                                                               | Jest (more config), `node:test` (weaker tooling), Testcontainers (slower, Docker API access on Windows)                                                                                                |
| Repository      | npm workspaces: `apps/api`, `apps/web`, `packages/shared` | No extra tool for reviewers; shared types                                                                                                              | Separate folders (duplicated types), pnpm or Turborepo (extra prerequisite)                                                                                                                            |
| Frontend        | Vite, React, TanStack Query, React Router, plain CSS      | Polling and mutation state for the order page; design is not a priority                                                                                | fetch with useEffect, SWR, TanStack Router, UI kits                                                                                                                                                    |
| Background work | Database as the queue: a worker process polls Postgres    | Work is written in the same transaction as the state change (transactional outbox), so nothing is lost between commit and enqueue; fewest moving parts | pg-boss or graphile-worker (a library's semantics to explain), Redis + BullMQ (extra infrastructure, enqueue not atomic with commit), in-process timers (lost on restart, duplicated across instances) |

## Business rules

### Customers, prices and VAT

| Decision                                                                                                                                                                  | Rejected                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| No sign-in: the customer enters an email once; the browser keeps it; the orders list shows that email's orders                                                            | Persona picker (a customer listing, out of scope); an unscoped list of all orders |
| Email lookup is trimmed and case-insensitive                                                                                                                              | Exact match                                                                       |
| Currency comes from `orderCurrency`, VAT from `deliveryCountry`, independently (a GB customer paying in EUR pays EUR prices and 20 % VAT)                                 | Deriving currency from country; refusing mismatched customers                     |
| A product with no price in the customer's currency is shown as not sold in it and refused by the API (422)                                                                | FX conversion; hiding the product                                                 |
| VAT: GB 20 %, IE 23 %, constants in the pricing module; the rate is stored on every order                                                                                 | A `vat_rates` table (the production path), env variables                          |
| VAT is charged on the net after discount                                                                                                                                  | VAT on the pre-discount net                                                       |
| Rounding per line, half up; order totals are sums of lines, so the lines always add up to what is charged (HMRC VAT Notice 700 §17 allows this when applied consistently) | Rounding once per order (can differ from the lines by one minor unit)             |
| The client sends the total it was quoted (`expectedTotalMinor`); a different server total gives 409 `PRICE_CHANGED` with the new quote                                    | Silently charging the new price                                                   |
| Customer, product, price, VAT and coupon data are copied onto the order and its lines; later changes do not alter past orders                                             | Reading live data when showing an order                                           |

### Coupons

| Decision                                                                                                                                                                                          | Rejected                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Eligible: belongs to the customer, not expired, not held or used by another order, and (for a category coupon) at least one line in that category. Codes are matched trimmed and case-insensitive | —                                                                                        |
| **Single use.** An order awaiting payment holds the coupon; payment consumes it; expiry or cancel releases it; a refund does not return it. Enforced by a partial unique index                    | Reusable until marked expired (unlimited reuse); consumed at creation and never released |
| A category coupon discounts matching lines only, and is refused if no line matches                                                                                                                | Accepting it with zero discount; requiring every line to match                           |
| One coupon per order                                                                                                                                                                              | Stacking                                                                                 |
| A 100 % coupon is allowed; the zero-total order still goes through the payment step, so the flow and email are the same                                                                           | Marking it paid at creation; capping discounts below 100 %                               |
| A coupon marked expired after an order was placed does not change that order                                                                                                                      | —                                                                                        |

### Stock and quantities

| Decision                                                                                                                     | Rejected                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **Stock is reserved when the order is created**, with a conditional decrement; released on expiry or cancel; kept on payment | Deducting at payment (a customer could pay and then fail on stock) |
| Products that allow selling out of stock may go negative; the negative part is the backorder quantity                        | Flooring at 0 (loses the backorder count); not tracking stock      |
| Quantity 1–99 per line, at most 20 lines; repeated products are merged into one line; empty orders are refused               | No limits                                                          |

### Statuses, payment and expiry

| Decision                                                                                                                                                                                                             | Rejected                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Two status fields, order and payment, as the brief names both (table below). Email status is read from the outbox, not stored on the order                                                                           | One combined status; a terminal `payment_failed`                       |
| A declined payment can be retried until the deadline; every attempt is stored                                                                                                                                        | Cancelling after 3 declines                                            |
| The deadline is strict and judged on the database clock: exactly one of "paid" and "expired" happens                                                                                                                 | A grace period (needed with a real provider, see Production readiness) |
| `expires_at` is set at creation (`ORDER_TTL_SECONDS`, default 600). Workers sweep every 5 s. Reads show an overdue order as expired, without actions, before the sweep reaches it                                    | Per-order delayed jobs; `pg_cron`                                      |
| Unpaid orders can be cancelled by the customer; cancel and expiry share one transition (stock and coupon released, abandoned +1)                                                                                     | No cancel (stock locked for the full 10 minutes)                       |
| `completedOrdersCount` +1 on payment and never decremented; `abandonedOrdersCount` +1 on expiry and on cancel. They are stored counters (the seed carries history) updated in the same transaction as the transition | Decrementing completed on refund; not counting cancels                 |

| Event                              | orderStatus        | paymentStatus    | Side effects (same transaction)                        |
| ---------------------------------- | ------------------ | ---------------- | ------------------------------------------------------ |
| create                             | `awaiting_payment` | `pending`        | reserve stock, hold coupon                             |
| payment declined                   | —                  | —                | attempt stored                                         |
| payment succeeded, before deadline | `confirmed`        | `paid`           | coupon consumed, completed +1, confirmation outbox row |
| deadline passed unpaid             | `cancelled`        | `expired`        | stock and coupon released, abandoned +1                |
| customer cancels unpaid            | `cancelled`        | `cancelled`      | stock and coupon released, abandoned +1                |
| refund requested                   | `confirmed`        | `refund_pending` | refund outbox row                                      |
| refund processed                   | `refunded`         | `refunded`       | —                                                      |

Any other transition is refused with 409. A CHECK constraint rejects any other status combination
in the database.

### Confirmation email and refunds

| Decision                                                                                                                                                                                                    | Rejected                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| The payment transaction writes one outbox row, unique per order and kind, so there is one confirmation per order                                                                                            | Sending from the request handler               |
| Retries with exponential backoff from `OUTBOX_RETRY_BASE_MS` (default 2 s), capped at 5 minutes. After `EMAIL_MAX_ATTEMPTS` (default 6) the email is `failed` and the order offers "Resend confirmation"    | Retrying forever; failing with a log line only |
| The email is plain text built from the order snapshot when sent; the delivered text is shown on the order page                                                                                              | Templates and localisation                     |
| **Refunds are asynchronous:** the request sets `refund_pending` and writes an outbox row; a worker calls the provider and sets `refunded`. A refund is never marked failed; it is retried until it succeeds | Synchronous refund                             |
| A refund does not restock (a refund is not a return), does not return the coupon, does not change counters, and sends no email                                                                              | Restocking; returning the coupon               |
| No refund time limit                                                                                                                                                                                        | A 30-day window                                |

## Concurrency, idempotency and multiple instances

- **Stock:** each line is a conditional `UPDATE … WHERE in_stock >= qty OR backorders allowed`.
  Products are locked in one order everywhere (ids sorted in JavaScript, not by SQL `ORDER BY`,
  whose order depends on the database collation), so concurrent orders cannot deadlock.
- **Order row lock:** payment, cancel and refund lock the order (`FOR UPDATE`). The expiry sweep
  claims rows with `FOR UPDATE SKIP LOCKED`, so it never waits on, or double-handles, an order
  another transaction holds. The paid update is also conditional on `payment_status = 'pending'`.
- **Deadline clock:** `clock_timestamp()`, read in a separate statement after the lock is held.
  `now()` is frozen at transaction start, and a value computed in the same `SELECT … FOR UPDATE`
  is evaluated before the lock wait; either would accept a payment that waited past the deadline.
  Deadlines are never compared on an instance's own clock.
- **Idempotency-Key** is required on create, pay and refund. The key is stored with a hash of the
  request: the same key and body return the original result (create answers 201 with
  `Idempotent-Replayed: true`); the same key with a different body gives 422; state guards give 409.
  Failed requests store nothing, so a retry simply runs again.
  - Create: unique (customer, key). Concurrent duplicates, on any instance, are serialised by a
    transaction-scoped advisory lock on (customer, key), so a duplicate for the last unit returns
    the order instead of failing on stock.
  - Pay: unique (order, key); every attempt is stored, including rejected ones.
  - Refund: the key of the request that started it is stored on the order; another key on an
    order already being refunded gets 409 `REFUND_ALREADY_REQUESTED`.
- **Outbox relay:** claim due rows in a short transaction (`SKIP LOCKED`, attempt counted, lease
  with a random token); call the provider with no transaction open; record the result only if the
  token still matches. A crashed worker's lease expires and another takes over; a stale worker's
  late result is ignored. Delivery is at-least-once, deduplicated by the provider on the outbox id.
  Only a completed refund changes an order; an email never does.
- **Overdue orders free their coupons early:** quote, create and `GET /customers/me` first expire
  that customer's overdue orders, in a separate transaction to keep the lock order.

## API and UI conventions

- Error precedence on create: validation → unknown customer (404) → product, price or coupon (422)
  → stock (422 `OUT_OF_STOCK`) → total differs from the quote (409 `PRICE_CHANGED`). Stock comes
  before price so a customer is not asked to accept a new price for an order that would then fail.
- Errors are `{ error: { code, message, details? } }` with stable codes, unknown routes included
  (404 `ROUTE_NOT_FOUND`).
- Orders list: newest first, 20 per page, keyset pagination with the last order's id as cursor.
- Request logs record the path without its query string, so customer emails are not logged.
- The API binds to `API_HOST` (default `127.0.0.1`; `0.0.0.0` in a container).
- The UI computes no money: every amount comes from `POST /quotes` or the order. It shows only the
  actions the server lists in `availableActions`.
- Idempotency keys in the browser: one per checkout attempt (a new one when the cart or coupon
  changes), one per refund request, one per payment click.
- The order page polls every 2 s while payment, email or refund is in progress; the countdown uses
  the server's clock (`serverTime`).
- The cart is kept in localStorage per email. It reserves nothing; stock is reserved at order
  creation.

## Known limitations

- No authentication: anyone who knows an email can see that customer's orders and coupons.
- Payment success is a button, not a provider webhook; there is no grace period for a payment in
  flight at the deadline.
- Stock held by an overdue order returns only when the sweep runs (default every 5 s); until then
  another customer may see the product as out of stock. The customer-facing status is exact.
- Email delivery is at-least-once, deduplicated by the provider's idempotency key; a provider
  without one could receive a duplicate after a crash between send and commit.
- A refund the provider keeps rejecting stays `refund_pending`; production needs an alert and a
  manual resolution path.
- A zero-total order (100 % coupon) still goes through the simulated payment step (including a
  simulated decline) and offers a refund of 0.00; a real integration would skip the provider.
- VAT rates are constants; a rate change needs a deploy.
- The email is plain text with no templates or localisation.

## Sources

- VAT, checked 2026-12-08: GB 20 % ([GOV.UK VAT rates](https://www.gov.uk/vat-rates)); IE 23 %
  ([Revenue current VAT rates](https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/current-vat-rates.aspx)).
- Rounding: [HMRC VAT Notice 700 §17](https://www.gov.uk/guidance/vat-guide-notice-700).
