import { sql } from 'kysely';
import type { Database } from '../db/database';
import { conflict, notFound } from '../http/errors';
import { isUuid } from '../orders/view';

/** Puts a permanently failed confirmation email back in the queue. */
export async function resendConfirmation(db: Database, orderId: string) {
  if (!isUuid(orderId)) throw notFound('ORDER_NOT_FOUND', 'Order not found.');
  const res = await db
    .updateTable('outbox')
    .set({
      status: 'pending',
      attempts: 0,
      next_attempt_at: sql<Date>`clock_timestamp()`,
      last_error: null,
    })
    .where('order_id', '=', orderId)
    .where('kind', '=', 'order_confirmation')
    .where('status', '=', 'failed')
    .executeTakeFirst();
  if (res.numUpdatedRows !== 1n) {
    throw conflict('EMAIL_NOT_FAILED', 'Only a failed confirmation email can be resent.');
  }
}
