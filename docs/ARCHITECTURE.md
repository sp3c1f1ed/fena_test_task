# Architecture

The module runs as stateless API instances and worker instances sharing one PostgreSQL database.
The reasons behind each choice are in [DECISIONS.md](DECISIONS.md); what is missing for production
is in [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

![Architecture](architecture.png)

Diagram source: [`architecture.mmd`](architecture.mmd) (Mermaid).

## Components

| Component            | Responsibility                                                                                                                                                                    | Status                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Browser (React)      | Catalogue, cart, checkout from server quotes, order page with live status and countdown, orders list. Computes no money; shows only the actions the server lists.                 | Implemented                                                                         |
| Load balancer + TLS  | Spreads requests over API instances. Any instance can serve any request, so no sticky sessions.                                                                                   | Needed for production. Locally the Vite dev server forwards `/api` to one instance. |
| API instances × N    | Validate, price with the one pricing function in `packages/shared`, change state in one transaction, and write outbox rows in that same transaction.                              | Implemented. `npm run dev:multi` runs two.                                          |
| Worker instances × N | Expiry sweep (ends unpaid orders past their deadline, releases stock and coupon) and outbox relay (confirmation emails, refunds) with retries.                                    | Implemented. Any number can run; they share work through row locks.                 |
| PostgreSQL           | Source of truth and work queue. Constraints enforce the invariants: no oversell, valid status pairs, totals add up, one successful payment, single-use coupon, one order per key. | Implemented in Docker. Production: managed, with backups and failover.              |
| Email provider       | Delivers the confirmation email; deduplicates on the outbox id sent as idempotency key.                                                                                           | Simulated (`sent_emails` table, configurable failure rate)                          |
| Payment provider     | Payment result and refunds.                                                                                                                                                       | Simulated. Payment is a button in the UI; refunds go through the relay.             |
| Message broker       | Only if outbox volume outgrows polling Postgres: the relay would publish to it instead of calling providers. The outbox table stays.                                              | Not built                                                                           |

## How the hard requirements are met

| Requirement                                       | Mechanism                                                                                                                                                                                       | Code                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| One pure pricing function on the server, snapshot | `priceOrder` (integer minor units, BigInt rounding) is called by quote and create; the order and its lines store every amount, rate and coupon used.                                            | `packages/shared/src/pricing.ts`, `orders/prepare.ts`                     |
| No oversell                                       | A conditional decrement per line (`in_stock >= qty` unless backorders are allowed), products locked in one fixed order, and a CHECK constraint as the last guard.                               | `orders/stock.ts`, migration `0001`                                       |
| Payment and expiry racing                         | Both need the order row lock. Payment reads the deadline with `clock_timestamp()` after taking it; the sweep skips locked rows; every transition is conditional on the current status.          | `orders/lock.ts`, `orders/payments.ts`, `orders/transitions.ts`           |
| Idempotent create and pay                         | `Idempotency-Key` stored with a request hash under a unique key; concurrent duplicate creates are serialised by an advisory lock on (customer, key).                                            | `orders/create-order.ts`, `orders/payments.ts`                            |
| Expiry without a browser, surviving restart       | The deadline is a column set from the database clock; any worker sweeps overdue rows; nothing is held in memory. Reads show an overdue order as expired before the sweep reaches it.            | `worker/jobs.ts`, `orders/view.ts`                                        |
| Email never changes the order; retried; sent once | The payment transaction writes one outbox row per order. The relay calls the provider outside any transaction and updates only the outbox row; retries with backoff; the provider deduplicates. | `outbox/relay.ts`, `outbox/providers.ts`                                  |
| Several instances without double-processing       | Work is claimed with `FOR UPDATE SKIP LOCKED` and a lease token; a result counts only if the token still matches, so a slow or crashed worker cannot overwrite a newer claim.                   | `outbox/relay.ts`, `orders/transitions.ts`, `test/multi-instance.test.ts` |

Paths under `orders/`, `outbox/` and `worker/` are in `apps/api/src`.
