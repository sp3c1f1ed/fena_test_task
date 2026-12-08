import { sql } from 'kysely';
import type { Database } from '../db/database';
import { conflict, notFound } from '../http/errors';
import { byLockOrder, lockOrder } from './lock';
import { isUuid } from './view';

/**
 * Ending an unpaid order: the one code path shared by the expiry sweep, the Cancel action and
 * the payment path when it finds the deadline passed.
 *
 * Postgres `now()` is frozen at the start of a transaction; deadlines are compared with
 * `clock_timestamp()` so a transaction that waited on a lock judges the deadline at the moment
 * it decides, not when it began.
 */

type EndReason = 'expired' | 'cancelled';

interface EndOptions {
  reason: EndReason;
  /** Restrict to one order (cancel, payment path). */
  orderId?: string;
  /** Restrict to one customer's orders (frees their coupons before a new order). */
  customerId?: string;
  limit?: number;
}

/**
 * Moves pending orders to cancelled + expired/cancelled, then releases their stock and adds to
 * `abandonedOrdersCount`, all inside the caller's transaction and only for rows this call
 * changed. The coupon is released implicitly: its unique index only covers holding statuses.
 *
 * Rows locked by another transaction (a payment in progress, another worker) are skipped,
 * never waited on: whichever transaction holds the row decides its fate. If the payment wins,
 * the row is no longer pending; if it loses, a later sweep picks the row up.
 */
export async function endUnpaidOrders(trx: Database, opts: EndOptions): Promise<string[]> {
  const deadline =
    opts.reason === 'expired'
      ? sql`expires_at <= clock_timestamp()`
      : sql`expires_at > clock_timestamp()`;
  const byOrder = opts.orderId ? sql`AND id = ${opts.orderId}` : sql``;
  const byCustomer = opts.customerId ? sql`AND customer_id = ${opts.customerId}` : sql``;

  const ended = await sql<{ id: string; customer_id: string }>`
    WITH target AS (
      SELECT id FROM orders
      WHERE payment_status = 'pending' AND ${deadline} ${byOrder} ${byCustomer}
      ORDER BY expires_at
      LIMIT ${opts.limit ?? 100}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE orders o
    SET order_status = 'cancelled',
        payment_status = ${opts.reason},
        cancelled_at = clock_timestamp(),
        updated_at = clock_timestamp()
    FROM target
    WHERE o.id = target.id
    RETURNING o.id, o.customer_id
  `.execute(trx);

  const rows = ended.rows;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  await releaseStock(trx, ids);

  // Counters, one update per customer in id order (consistent lock order, no deadlocks).
  const perCustomer = new Map<string, number>();
  for (const r of rows) perCustomer.set(r.customer_id, (perCustomer.get(r.customer_id) ?? 0) + 1);
  for (const [customerId, n] of [...perCustomer].sort(([a], [b]) => byLockOrder(a, b))) {
    await trx
      .updateTable('customers')
      .set((eb) => ({ abandoned_orders_count: eb('abandoned_orders_count', '+', n) }))
      .where('id', '=', customerId)
      .execute();
  }
  return ids;
}

/** Returns reserved quantities to stock, locking products in the same order as `reserveStock`. */
async function releaseStock(trx: Database, orderIds: string[]) {
  const totals = await trx
    .selectFrom('order_lines')
    .select(['product_id', (eb) => eb.fn.sum<string>('quantity').as('qty')])
    .where('order_id', 'in', orderIds)
    .groupBy('product_id')
    .execute();
  totals.sort((a, b) => byLockOrder(a.product_id, b.product_id));
  for (const t of totals) {
    await trx
      .updateTable('products')
      .set((eb) => ({ in_stock: eb('in_stock', '+', Number(t.qty)) }))
      .where('id', '=', t.product_id)
      .execute();
  }
}

/** One sweep pass: expires overdue orders in batches, each batch its own short transaction. */
export async function expireOverdueOrders(
  db: Database,
  opts: { customerId?: string; batchSize?: number } = {},
): Promise<number> {
  const batchSize = opts.batchSize ?? 100;
  let total = 0;
  for (;;) {
    const ids = await db.transaction().execute((trx) =>
      endUnpaidOrders(trx, {
        reason: 'expired',
        limit: batchSize,
        ...(opts.customerId && { customerId: opts.customerId }),
      }),
    );
    total += ids.length;
    if (ids.length < batchSize) return total;
  }
}

/** Cancels an unpaid order. Repeating it on an order the customer already cancelled is a no-op. */
export async function cancelOrder(db: Database, orderId: string): Promise<void> {
  if (!isUuid(orderId)) throw notFound('ORDER_NOT_FOUND', 'Order not found.');

  const outcome = await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, orderId);

    if (order.payment_status === 'pending') {
      if (!order.overdue) {
        const cancelled = await endUnpaidOrders(trx, { reason: 'cancelled', orderId });
        if (cancelled.length === 1) return 'cancelled';
        // The deadline passed between the check and the update: it expires instead.
      }
      await endUnpaidOrders(trx, { reason: 'expired', orderId });
      return 'expired';
    }
    return order.payment_status;
  });

  if (outcome === 'cancelled') return;
  if (outcome === 'expired')
    throw conflict('ORDER_EXPIRED', 'The payment window for this order has closed.');
  throw conflict('ORDER_NOT_CANCELLABLE', 'Only unpaid orders can be cancelled.');
}
