import { sql } from 'kysely';
import type { PricingCoupon } from '@fena/shared';
import type { Database } from '../db/database';
import type { Customer } from '../db/schema';
import { notFound, unprocessable } from '../http/errors';

/** Payment statuses in which an order holds or has consumed its coupon (not returned on refund). */
const COUPON_HOLDING_STATUSES = ['pending', 'paid', 'refund_pending', 'refunded'] as const;

/** Trimmed, case-insensitive. Uses the `lower(email)` unique index. */
export async function findCustomerByEmail(db: Database, email: string): Promise<Customer> {
  const customer = await db
    .selectFrom('customers')
    .selectAll()
    .where(sql<string>`lower(email)`, '=', email.trim().toLowerCase())
    .executeTakeFirst();
  if (!customer) throw notFound('CUSTOMER_NOT_FOUND', 'No customer with this email address.');
  return customer;
}

export interface EligibleCoupon extends PricingCoupon {
  id: string;
}

/** Coupons of the customer that are not expired and not held or used by any order. */
export async function listAvailableCoupons(
  db: Database,
  customerId: string,
): Promise<EligibleCoupon[]> {
  const rows = await db
    .selectFrom('coupons as c')
    .select(['c.id', 'c.code', 'c.discount_bps', 'c.category'])
    .where('c.customer_id', '=', customerId)
    .where('c.expired', '=', false)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('orders as o')
            .select('o.id')
            .whereRef('o.coupon_id', '=', 'c.id')
            .where('o.payment_status', 'in', COUPON_HOLDING_STATUSES),
        ),
      ),
    )
    .orderBy('c.code')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    discountBps: r.discount_bps,
    category: r.category,
  }));
}

/**
 * Checks a coupon code for this customer. The final guard against two orders using the
 * same coupon concurrently is the `orders_coupon_single_use_uq` index at insert time.
 */
export async function findEligibleCoupon(
  db: Database,
  customerId: string,
  code: string,
): Promise<EligibleCoupon> {
  const coupon = await db
    .selectFrom('coupons')
    .selectAll()
    .where('customer_id', '=', customerId)
    .where(sql<string>`lower(code)`, '=', code.trim().toLowerCase())
    .executeTakeFirst();
  if (!coupon)
    throw unprocessable('COUPON_NOT_FOUND', `Coupon ${code} does not exist for this customer.`);
  if (coupon.expired) throw unprocessable('COUPON_EXPIRED', `Coupon ${coupon.code} has expired.`);

  const holder = await db
    .selectFrom('orders')
    .select('id')
    .where('coupon_id', '=', coupon.id)
    .where('payment_status', 'in', COUPON_HOLDING_STATUSES)
    .executeTakeFirst();
  if (holder) {
    throw unprocessable('COUPON_IN_USE', `Coupon ${coupon.code} is already used by another order.`);
  }
  return {
    id: coupon.id,
    code: coupon.code,
    discountBps: coupon.discount_bps,
    category: coupon.category,
  };
}
