import { sql } from 'kysely';
import type { Database } from '../db/database';
import { conflict, notFound } from '../http/errors';
import { lockOrder } from './lock';
import { isUuid } from './view';

/**
 * Requests a full refund. Asynchronous: this sets `refund_pending` and queues a refund row in the
 * same transaction; the worker calls the provider and sets `refunded`.
 * No restock, coupon not returned, counters unchanged.
 *
 * Idempotency: the request's key is stored on the order. The same key again returns the
 * current state; another key on an order already being refunded is refused.
 */
export async function requestRefund(db: Database, orderId: string, idempotencyKey: string) {
  if (!isUuid(orderId)) throw notFound('ORDER_NOT_FOUND', 'Order not found.');

  await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, orderId);
    const { refund_idempotency_key: existingKey } = await trx
      .selectFrom('orders')
      .select('refund_idempotency_key')
      .where('id', '=', orderId)
      .executeTakeFirstOrThrow();

    if (order.payment_status === 'refund_pending' || order.payment_status === 'refunded') {
      if (existingKey === idempotencyKey) return;
      throw conflict(
        'REFUND_ALREADY_REQUESTED',
        'A refund has already been requested for this order.',
      );
    }
    if (order.payment_status !== 'paid') {
      throw conflict('ORDER_NOT_REFUNDABLE', 'Only paid orders can be refunded.');
    }

    await trx
      .updateTable('orders')
      .set({
        payment_status: 'refund_pending',
        refund_requested_at: sql<Date>`clock_timestamp()`,
        refund_idempotency_key: idempotencyKey,
        updated_at: sql<Date>`clock_timestamp()`,
      })
      .where('id', '=', orderId)
      .execute();
    await trx
      .insertInto('outbox')
      .values({ kind: 'refund', order_id: orderId, payload: JSON.stringify({}) })
      .execute();
  });
}
