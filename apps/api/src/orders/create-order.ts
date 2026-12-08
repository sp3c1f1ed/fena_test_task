import { sql } from 'kysely';
import { mergeItems, type CreateOrderRequest, type OrderView } from '@fena/shared';
import type { Database } from '../db/database';
import type { Customer } from '../db/schema';
import { findCustomerByEmail } from '../customers/repository';
import { conflict, isUniqueViolation, unprocessable } from '../http/errors';
import { assertSameRequest, requestHash } from '../http/idempotency';
import { prepareOrder } from './prepare';
import { reserveStock } from './stock';
import { expireOverdueOrders } from './transitions';
import { loadOrderView } from './view';

export interface CreateOrderResult {
  order: OrderView;
  /** true when this call returned the order created by an earlier call with the same key. */
  replayed: boolean;
}

/**
 * Creates an order in one transaction: price → reserve stock → compare with the quoted total →
 * insert order (holding the coupon) and lines. Any failure rolls everything back.
 *
 * Duplicate requests: the order row carries (customer_id, idempotency_key) under a unique
 * constraint. A sequential retry finds the existing order up front. Concurrent duplicates are
 * serialised by a transaction-scoped advisory lock on (customer, key): the later one waits, then
 * sees the committed order and returns it. The unique key stays as the last line of defence.
 */
export async function createOrder(
  db: Database,
  ttlSeconds: number,
  idempotencyKey: string,
  request: CreateOrderRequest,
): Promise<CreateOrderResult> {
  const customer = await findCustomerByEmail(db, request.email);
  const hash = requestHash({
    email: request.email,
    items: mergeItems(request.items).sort((a, b) => (a.productId < b.productId ? -1 : 1)),
    couponCode: request.couponCode?.toLowerCase() ?? null,
    expectedTotalMinor: request.expectedTotalMinor,
  });

  const earlier = await replay(db, customer.id, idempotencyKey, hash);
  if (earlier) return earlier;

  // Frees coupons still held by this customer's overdue orders before the sweep reaches them.
  // Its own transaction: mixing it into the order transaction would break the lock order.
  await expireOverdueOrders(db, { customerId: customer.id });

  try {
    const outcome = await db.transaction().execute(async (trx) => {
      // Same-key requests run one at a time, on any instance. Without this a concurrent
      // duplicate could fail on stock the original just took (OUT_OF_STOCK) before it ever
      // reached the unique key, and the client would see an error for an order that exists.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`order:${customer.id}:${idempotencyKey}`}, 0))`.execute(
        trx,
      );
      const existing = await trx
        .selectFrom('orders')
        .select(['id', 'request_hash'])
        .where('customer_id', '=', customer.id)
        .where('idempotency_key', '=', idempotencyKey)
        .executeTakeFirst();
      if (existing) {
        assertSameRequest(existing.request_hash, hash);
        return { orderId: existing.id, replayed: true };
      }
      const orderId = await insertOrder(trx, customer, request, ttlSeconds, idempotencyKey, hash);
      return { orderId, replayed: false };
    });
    return { order: await loadOrderView(db, outcome.orderId), replayed: outcome.replayed };
  } catch (err) {
    if (isUniqueViolation(err, 'orders_idempotency_uq')) {
      const winner = await replay(db, customer.id, idempotencyKey, hash);
      if (winner) return winner;
    }
    if (isUniqueViolation(err, 'orders_coupon_single_use_uq')) {
      throw unprocessable(
        'COUPON_IN_USE',
        `Coupon ${request.couponCode} is already used by another order.`,
      );
    }
    throw err;
  }
}

async function replay(
  db: Database,
  customerId: string,
  idempotencyKey: string,
  hash: string,
): Promise<CreateOrderResult | null> {
  const existing = await db
    .selectFrom('orders')
    .select(['id', 'request_hash'])
    .where('customer_id', '=', customerId)
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();
  if (!existing) return null;
  assertSameRequest(existing.request_hash, hash);
  return { order: await loadOrderView(db, existing.id), replayed: true };
}

async function insertOrder(
  trx: Database,
  customer: Customer,
  request: CreateOrderRequest,
  ttlSeconds: number,
  idempotencyKey: string,
  hash: string,
): Promise<string> {
  const { priced, coupon } = await prepareOrder(trx, customer, request);

  // Stock first: "out of stock" outranks "price changed", which would only lead to a second failure.
  // Both run in this transaction, so a refusal here also undoes the reservation.
  await reserveStock(trx, priced.lines);

  if (priced.totalMinor !== request.expectedTotalMinor) {
    throw conflict('PRICE_CHANGED', 'The total has changed since your quote. Please review it.', {
      quote: priced,
    });
  }

  const order = await trx
    .insertInto('orders')
    .values({
      customer_id: customer.id,
      customer_name: customer.name,
      customer_email: customer.email,
      delivery_country: priced.deliveryCountry,
      currency: priced.currency,
      vat_rate_bps: priced.vatRateBps,
      coupon_id: coupon?.id ?? null,
      coupon_code: coupon?.code ?? null,
      coupon_discount_bps: coupon?.discountBps ?? null,
      coupon_category: coupon?.category ?? null,
      subtotal_minor: priced.subtotalMinor,
      discount_minor: priced.discountMinor,
      vat_minor: priced.vatMinor,
      total_minor: priced.totalMinor,
      order_status: 'awaiting_payment',
      payment_status: 'pending',
      // Database clock, not this instance's clock: instances may disagree.
      expires_at: sql<Date>`now() + make_interval(secs => ${ttlSeconds})`,
      idempotency_key: idempotencyKey,
      request_hash: hash,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  await trx
    .insertInto('order_lines')
    .values(
      priced.lines.map((l, i) => ({
        order_id: order.id,
        line_no: i + 1,
        product_id: l.productId,
        product_name: l.name,
        product_category: l.category,
        unit_price_minor: l.unitPriceMinor,
        quantity: l.quantity,
        net_minor: l.netMinor,
        discount_minor: l.discountMinor,
        vat_minor: l.vatMinor,
        total_minor: l.totalMinor,
      })),
    )
    .execute();

  return order.id;
}
