import { sql } from 'kysely';
import type { Database } from '../db/database';
import { notFound } from '../http/errors';

/**
 * The one ordering for taking several row locks (products, customers). Every code path sorts
 * with this, in JavaScript, so two transactions always lock in the same order and cannot
 * deadlock. Not SQL ORDER BY: its result depends on the database collation (en_US on glibc/ICU
 * orders case and punctuation differently from a plain code-unit comparison).
 */
export const byLockOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Locks the order row, then reads the deadline in a second statement.
 *
 * Doing both in one `SELECT … FOR UPDATE` is wrong: Postgres computes the select list when it
 * first reads the row, before waiting for the lock, and does not recompute it unless the row
 * was modified meanwhile. A payment that waited past the deadline would see "not overdue".
 */
export async function lockOrder(trx: Database, orderId: string) {
  const order = await trx
    .selectFrom('orders')
    .select(['id', 'customer_id', 'payment_status'])
    .where('id', '=', orderId)
    .forUpdate()
    .executeTakeFirst();
  if (!order) throw notFound('ORDER_NOT_FOUND', 'Order not found.');
  const { overdue } = await trx
    .selectFrom('orders')
    .select(sql<boolean>`expires_at <= clock_timestamp()`.as('overdue'))
    .where('id', '=', orderId)
    .executeTakeFirstOrThrow();
  return { ...order, overdue };
}
