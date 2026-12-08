import { sql } from 'kysely';
import type {
  ConfirmationEmailView,
  OrderAction,
  OrderListView,
  OrderStatus,
  OrderView,
  PaymentStatus,
  RefundView,
} from '@fena/shared';
import type { Database } from '../db/database';
import { notFound, unprocessable } from '../http/errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (id: string) => UUID.test(id);

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** True when a pending order is past its deadline but not yet processed by the sweep. */
const overdueSql = sql<boolean>`(payment_status = 'pending' AND expires_at <= clock_timestamp())`;

/** An overdue order is shown as expired immediately; the sweep catches up on side effects. */
function effectiveStatus(
  orderStatus: OrderStatus,
  paymentStatus: PaymentStatus,
  overdue: boolean,
): { orderStatus: OrderStatus; paymentStatus: PaymentStatus } {
  return overdue
    ? { orderStatus: 'cancelled', paymentStatus: 'expired' }
    : { orderStatus, paymentStatus };
}

/** The server decides which actions exist; the UI only renders them. */
function availableActions(
  paymentStatus: PaymentStatus,
  email: ConfirmationEmailView | null,
): OrderAction[] {
  const actions: OrderAction[] = [];
  if (paymentStatus === 'pending') actions.push('pay', 'cancel');
  if (paymentStatus === 'paid') actions.push('request_refund');
  if (email?.status === 'failed') actions.push('resend_confirmation');
  return actions;
}

export async function loadOrderView(db: Database, id: string): Promise<OrderView> {
  if (!isUuid(id)) throw notFound('ORDER_NOT_FOUND', 'Order not found.');
  const o = await db
    .selectFrom('orders')
    .selectAll()
    .select([overdueSql.as('overdue'), sql<Date>`clock_timestamp()`.as('server_time')])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!o) throw notFound('ORDER_NOT_FOUND', 'Order not found.');

  const [lines, attempts, outbox] = await Promise.all([
    db
      .selectFrom('order_lines')
      .selectAll()
      .where('order_id', '=', id)
      .orderBy('line_no')
      .execute(),
    db
      .selectFrom('payment_attempts')
      .select(['id', 'outcome', 'reason', 'created_at'])
      .where('order_id', '=', id)
      .orderBy('created_at')
      .execute(),
    db
      .selectFrom('outbox as ob')
      // The outbox id is the idempotency key sent to the provider.
      .leftJoin('sent_emails as se', (join) =>
        join.on(sql<boolean>`se.idempotency_key = ob.id::text`),
      )
      .select([
        'ob.kind',
        'ob.status',
        'ob.attempts',
        'ob.last_error',
        'ob.next_attempt_at',
        'ob.done_at',
        'se.to_address',
        'se.subject',
        'se.body',
      ])
      .where('ob.order_id', '=', id)
      .execute(),
  ]);
  const email = outbox.find((r) => r.kind === 'order_confirmation');
  const refundRow = outbox.find((r) => r.kind === 'refund');

  const confirmationEmail: ConfirmationEmailView | null = email
    ? {
        status: email.status === 'done' ? 'sent' : email.status,
        attempts: email.attempts,
        lastError: email.last_error,
        nextAttemptAt: email.status === 'pending' ? iso(email.next_attempt_at) : null,
        sentAt: iso(email.done_at),
        content:
          email.to_address !== null && email.subject !== null && email.body !== null
            ? { to: email.to_address, subject: email.subject, body: email.body }
            : null,
      }
    : null;
  const refund: RefundView | null = refundRow
    ? {
        status: refundRow.status === 'done' ? 'done' : 'pending',
        attempts: refundRow.attempts,
        lastError: refundRow.last_error,
        nextAttemptAt: refundRow.status === 'pending' ? iso(refundRow.next_attempt_at) : null,
      }
    : null;
  const status = effectiveStatus(o.order_status, o.payment_status, o.overdue);

  return {
    id: o.id,
    ...status,
    availableActions: availableActions(status.paymentStatus, confirmationEmail),
    customer: { name: o.customer_name, email: o.customer_email },
    currency: o.currency,
    deliveryCountry: o.delivery_country,
    vatRateBps: o.vat_rate_bps,
    coupon:
      o.coupon_code !== null && o.coupon_discount_bps !== null
        ? { code: o.coupon_code, discountBps: o.coupon_discount_bps, category: o.coupon_category }
        : null,
    lines: lines.map((l) => ({
      productId: l.product_id,
      name: l.product_name,
      category: l.product_category,
      unitPriceMinor: l.unit_price_minor,
      quantity: l.quantity,
      netMinor: l.net_minor,
      discountMinor: l.discount_minor,
      vatMinor: l.vat_minor,
      totalMinor: l.total_minor,
    })),
    subtotalMinor: o.subtotal_minor,
    discountMinor: o.discount_minor,
    vatMinor: o.vat_minor,
    totalMinor: o.total_minor,
    paymentAttempts: attempts.map((a) => ({
      id: a.id,
      outcome: a.outcome,
      reason: a.reason,
      createdAt: a.created_at.toISOString(),
    })),
    confirmationEmail,
    refund,
    createdAt: o.created_at.toISOString(),
    expiresAt: o.expires_at.toISOString(),
    paidAt: iso(o.paid_at),
    cancelledAt: iso(o.cancelled_at),
    refundRequestedAt: iso(o.refund_requested_at),
    refundedAt: iso(o.refunded_at),
    serverTime: o.server_time.toISOString(),
  };
}

const PAGE_SIZE = 20;

/**
 * Keyset pagination. The cursor is the id of the last order on the page; the next page
 * compares against that order's exact created_at in SQL, so microsecond timestamps never lose
 * or repeat rows and new orders do not shift pages.
 */
export async function listOrders(
  db: Database,
  customerId: string,
  cursor?: string,
): Promise<OrderListView> {
  let query = db
    .selectFrom('orders as o')
    .select([
      'o.id',
      'o.created_at',
      'o.expires_at',
      'o.order_status',
      'o.payment_status',
      'o.currency',
      'o.total_minor',
      overdueSql.as('overdue'),
      (eb) =>
        eb
          .selectFrom('order_lines as l')
          .select((e) => e.fn.coalesce(e.fn.sum<string>('l.quantity'), sql<string>`0`).as('n'))
          .whereRef('l.order_id', '=', 'o.id')
          .as('item_count'),
    ])
    .where('o.customer_id', '=', customerId)
    .orderBy('o.created_at', 'desc')
    .orderBy('o.id', 'desc')
    .limit(PAGE_SIZE + 1);

  if (cursor !== undefined) {
    if (!isUuid(cursor)) throw unprocessable('INVALID_CURSOR', 'Invalid cursor.');
    query = query.where(
      sql<boolean>`(o.created_at, o.id) < (SELECT created_at, id FROM orders WHERE id = ${cursor})`,
    );
  }

  const rows = await query.execute();
  const page = rows.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({
      id: r.id,
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      ...effectiveStatus(r.order_status, r.payment_status, r.overdue),
      currency: r.currency,
      totalMinor: r.total_minor,
      itemCount: Number(r.item_count ?? 0),
    })),
    nextCursor: rows.length > PAGE_SIZE && last ? last.id : null,
  };
}
