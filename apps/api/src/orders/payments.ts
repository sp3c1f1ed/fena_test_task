import { sql } from 'kysely';
import type { PaymentAttemptRequest, PaymentOutcome } from '@fena/shared';
import type { Database } from '../db/database';
import { conflict, notFound } from '../http/errors';
import { assertSameRequest, requestHash } from '../http/idempotency';
import { lockOrder } from './lock';
import { endUnpaidOrders } from './transitions';
import { isUuid } from './view';

const NOT_PAYABLE: Record<string, string> = {
  ORDER_EXPIRED: 'The payment window for this order has closed.',
  ORDER_CANCELLED: 'This order was cancelled.',
  ORDER_ALREADY_PAID: 'This order has already been paid.',
};

export interface PaymentResult {
  attemptId: string;
  outcome: PaymentOutcome;
  reason: string | null;
}

/**
 * Records a simulated payment attempt.
 *
 * The order row is locked FOR UPDATE first, so payments, cancels and the expiry sweep on the
 * same order are serialised; the sweep skips a locked row instead of waiting. The deadline is
 * then checked against `clock_timestamp()`: exactly one of "paid" and "expired" can happen.
 *
 * Success, in the same transaction: statuses → confirmed/paid, completedOrdersCount + 1, and an
 * outbox row for the confirmation email. Its unique (order_id, kind) makes a second email
 * for the same order impossible.
 *
 * Every attempt is stored, including rejected ones (order no longer payable), so a retried
 * request with the same Idempotency-Key gets the same answer.
 */
export async function attemptPayment(
  db: Database,
  orderId: string,
  idempotencyKey: string,
  request: PaymentAttemptRequest,
): Promise<PaymentResult> {
  if (!isUuid(orderId)) throw notFound('ORDER_NOT_FOUND', 'Order not found.');
  const hash = requestHash(request);

  const result = await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, orderId);

    // Under the order lock, a duplicate request cannot slip in between this check and the insert.
    const earlier = await trx
      .selectFrom('payment_attempts')
      .select(['id', 'outcome', 'reason', 'request_hash'])
      .where('order_id', '=', orderId)
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    if (earlier) {
      assertSameRequest(earlier.request_hash, hash);
      return { attemptId: earlier.id, outcome: earlier.outcome, reason: earlier.reason };
    }

    const record = async (
      outcome: PaymentOutcome,
      reason: string | null,
    ): Promise<PaymentResult> => {
      const row = await trx
        .insertInto('payment_attempts')
        .values({
          order_id: orderId,
          outcome,
          reason,
          idempotency_key: idempotencyKey,
          request_hash: hash,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { attemptId: row.id, outcome, reason };
    };

    if (order.payment_status === 'pending' && order.overdue) {
      await endUnpaidOrders(trx, { reason: 'expired', orderId });
      return record('rejected', 'ORDER_EXPIRED');
    }
    if (order.payment_status !== 'pending') {
      const reason =
        order.payment_status === 'expired'
          ? 'ORDER_EXPIRED'
          : order.payment_status === 'cancelled'
            ? 'ORDER_CANCELLED'
            : 'ORDER_ALREADY_PAID';
      return record('rejected', reason);
    }
    if (request.outcome === 'declined') {
      return record('declined', 'CARD_DECLINED');
    }

    const paid = await record('succeeded', null);
    // Conditional as well as locked: correctness must not rest on one mechanism alone.
    const updated = await trx
      .updateTable('orders')
      .set({
        order_status: 'confirmed',
        payment_status: 'paid',
        paid_at: sql<Date>`clock_timestamp()`,
        updated_at: sql<Date>`clock_timestamp()`,
      })
      .where('id', '=', orderId)
      .where('payment_status', '=', 'pending')
      .executeTakeFirst();
    if (updated.numUpdatedRows !== 1n)
      throw new Error(`order ${orderId} changed state during payment`);
    await trx
      .updateTable('customers')
      .set((eb) => ({ completed_orders_count: eb('completed_orders_count', '+', 1) }))
      .where('id', '=', order.customer_id)
      .execute();
    await trx
      .insertInto('outbox')
      .values({ kind: 'order_confirmation', order_id: orderId, payload: JSON.stringify({}) })
      .execute();
    return paid;
  });

  if (result.outcome === 'rejected') {
    const code = result.reason ?? 'ORDER_NOT_PAYABLE';
    throw conflict(code, NOT_PAYABLE[code] ?? 'This order cannot be paid.');
  }
  return result;
}
