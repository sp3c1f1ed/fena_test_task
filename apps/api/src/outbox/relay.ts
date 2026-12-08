import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database';
import { loadOrderView } from '../orders/view';
import { renderConfirmationEmail } from './confirmation-email';
import type { Providers } from './providers';

/**
 * Outbox relay: delivers work that state changes committed to the `outbox` table.
 *
 *  1. claim — a short transaction takes due rows with FOR UPDATE SKIP LOCKED, counts the attempt
 *     and sets a lease (`locked_until`, `lease_token`). Several workers never claim the same row.
 *  2. call the provider — with no transaction or lock held.
 *  3. record the result — only if this worker still holds the lease (matching token).
 *
 * If a worker dies after the provider call but before step 3, its lease expires and another
 * worker repeats the call with the same idempotency key (the outbox id). Delivery is therefore
 * at-least-once, made effectively-once by the provider's deduplication.
 *
 * Nothing here touches order or payment status, except completing a refund — which is the
 * purpose of a refund row. An email failure can never change an order.
 */

export interface RelaySettings {
  leaseMs: number;
  retryBaseMs: number;
  /** Attempts before an email is marked failed. Refunds are retried until they succeed. */
  emailMaxAttempts: number;
  batchSize?: number;
}

const MAX_RETRY_DELAY_MS = 5 * 60_000;

/** Exponential backoff: base, 2×base, 4×base … capped at 5 minutes. */
export function retryDelayMs(attempt: number, baseMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

export interface ClaimedRow {
  id: string;
  kind: 'order_confirmation' | 'refund';
  order_id: string;
  attempts: number;
  lease_token: string;
}

export async function claimDue(
  db: Database,
  limit: number,
  leaseMs: number,
): Promise<ClaimedRow[]> {
  const res = await sql<ClaimedRow>`
    UPDATE outbox
    SET attempts = attempts + 1,
        locked_until = clock_timestamp() + make_interval(secs => ${leaseMs / 1000}),
        lease_token = gen_random_uuid()
    WHERE id IN (
      SELECT id FROM outbox
      WHERE status = 'pending'
        AND next_attempt_at <= clock_timestamp()
        AND (locked_until IS NULL OR locked_until <= clock_timestamp())
      ORDER BY next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, kind, order_id, attempts, lease_token
  `.execute(db);
  return res.rows;
}

/** Marks a claimed row done. Returns false if the lease was lost to another worker. */
export async function markDone(db: Database, row: ClaimedRow): Promise<boolean> {
  const res = await db
    .updateTable('outbox')
    .set({
      status: 'done',
      done_at: sql<Date>`clock_timestamp()`,
      locked_until: null,
      lease_token: null,
      last_error: null,
    })
    .where('id', '=', row.id)
    .where('lease_token', '=', row.lease_token)
    .executeTakeFirst();
  return res.numUpdatedRows === 1n;
}

async function markFailedAttempt(
  db: Database,
  row: ClaimedRow,
  error: string,
  settings: RelaySettings,
): Promise<'retry' | 'failed' | 'lost'> {
  const giveUp = row.kind === 'order_confirmation' && row.attempts >= settings.emailMaxAttempts;
  const delayMs = retryDelayMs(row.attempts, settings.retryBaseMs);
  const res = await db
    .updateTable('outbox')
    .set({
      status: giveUp ? 'failed' : 'pending',
      next_attempt_at: sql<Date>`clock_timestamp() + make_interval(secs => ${delayMs / 1000})`,
      locked_until: null,
      lease_token: null,
      last_error: error.slice(0, 500),
    })
    .where('id', '=', row.id)
    .where('lease_token', '=', row.lease_token)
    .executeTakeFirst();
  if (res.numUpdatedRows !== 1n) return 'lost';
  return giveUp ? 'failed' : 'retry';
}

async function deliverConfirmation(db: Database, providers: Providers, row: ClaimedRow) {
  const order = await loadOrderView(db, row.order_id);
  await providers.email.send(renderConfirmationEmail(order, row.id));
  await markDone(db, row);
}

async function deliverRefund(db: Database, providers: Providers, row: ClaimedRow) {
  const order = await loadOrderView(db, row.order_id);
  await providers.refund.refund({
    idempotencyKey: row.id,
    orderId: order.id,
    amountMinor: order.totalMinor,
    currency: order.currency,
  });
  // Completing the refund and the outbox row together: both or neither.
  await db.transaction().execute(async (trx) => {
    if (!(await markDone(trx, row))) return;
    await trx
      .updateTable('orders')
      .set({
        order_status: 'refunded',
        payment_status: 'refunded',
        refunded_at: sql<Date>`clock_timestamp()`,
        updated_at: sql<Date>`clock_timestamp()`,
      })
      .where('id', '=', row.order_id)
      .where('payment_status', '=', 'refund_pending')
      .execute();
  });
}

/** One relay pass. Returns how many rows were handled (delivered or failed). */
export async function relayOnce(
  db: Database,
  providers: Providers,
  settings: RelaySettings,
  log?: Logger,
): Promise<number> {
  const rows = await claimDue(db, settings.batchSize ?? 20, settings.leaseMs);
  await Promise.all(
    rows.map(async (row) => {
      try {
        if (row.kind === 'order_confirmation') await deliverConfirmation(db, providers, row);
        else await deliverRefund(db, providers, row);
        log?.info(
          { outboxId: row.id, kind: row.kind, orderId: row.order_id, attempt: row.attempts },
          'delivered',
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const result = await markFailedAttempt(db, row, message, settings);
        log?.warn(
          {
            outboxId: row.id,
            kind: row.kind,
            orderId: row.order_id,
            attempt: row.attempts,
            result,
            err: message,
          },
          result === 'failed' ? 'delivery failed permanently' : 'delivery failed, will retry',
        );
      }
    }),
  );
  return rows.length;
}
