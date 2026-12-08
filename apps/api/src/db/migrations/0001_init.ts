import { sql, type Kysely } from 'kysely';

/**
 * Initial schema. Invariants that must hold under concurrency are enforced here,
 * not only in application code:
 *  - stock never negative unless the product allows backorders (CHECK on products)
 *  - a coupon is held by at most one live or completed order (partial unique index)
 *  - an order has at most one successful payment (partial unique index)
 *  - one outbox row per (order, kind): one confirmation email per order
 *  - order and payment statuses only in valid combinations (CHECK on orders)
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE customers (
      id                      text PRIMARY KEY,
      name                    text NOT NULL,
      email                   text NOT NULL,
      delivery_country        text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
      order_currency          text NOT NULL CHECK (order_currency IN ('GBP', 'EUR')),
      completed_orders_count  integer NOT NULL DEFAULT 0 CHECK (completed_orders_count >= 0),
      abandoned_orders_count  integer NOT NULL DEFAULT 0 CHECK (abandoned_orders_count >= 0)
    );
    CREATE UNIQUE INDEX customers_email_uq ON customers (lower(email));

    CREATE TABLE coupons (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id   text NOT NULL REFERENCES customers (id),
      code          text NOT NULL,
      expired       boolean NOT NULL,
      discount_bps  integer NOT NULL CHECK (discount_bps > 0 AND discount_bps <= 10000),
      category      text CHECK (category IN ('furniture', 'electronics'))
    );
    CREATE UNIQUE INDEX coupons_customer_code_uq ON coupons (customer_id, lower(code));

    CREATE TABLE products (
      id                               text PRIMARY KEY,
      name                             text NOT NULL,
      short_description                text NOT NULL,
      in_stock                         integer NOT NULL,
      allow_selling_when_out_of_stock  boolean NOT NULL,
      category                         text CHECK (category IN ('furniture', 'electronics')),
      price_gbp_minor                  integer CHECK (price_gbp_minor >= 0),
      price_eur_minor                  integer CHECK (price_eur_minor >= 0),
      CONSTRAINT products_no_oversell CHECK (allow_selling_when_out_of_stock OR in_stock >= 0)
    );

    CREATE TABLE orders (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id          text NOT NULL REFERENCES customers (id),
      customer_name        text NOT NULL,
      customer_email       text NOT NULL,
      delivery_country     text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
      currency             text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
      vat_rate_bps         integer NOT NULL CHECK (vat_rate_bps >= 0),
      coupon_id            uuid REFERENCES coupons (id),
      coupon_code          text,
      coupon_discount_bps  integer,
      coupon_category      text,
      subtotal_minor       integer NOT NULL CHECK (subtotal_minor >= 0),
      discount_minor       integer NOT NULL CHECK (discount_minor >= 0),
      vat_minor            integer NOT NULL CHECK (vat_minor >= 0),
      total_minor          integer NOT NULL CHECK (total_minor >= 0),
      order_status         text NOT NULL,
      payment_status       text NOT NULL,
      expires_at           timestamptz NOT NULL,
      paid_at              timestamptz,
      cancelled_at         timestamptz,
      refund_requested_at  timestamptz,
      refunded_at          timestamptz,
      idempotency_key      text NOT NULL,
      request_hash         text NOT NULL,
      created_at           timestamptz NOT NULL DEFAULT now(),
      updated_at           timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orders_totals_add_up CHECK (total_minor = subtotal_minor - discount_minor + vat_minor),
      CONSTRAINT orders_valid_status CHECK (
           (order_status = 'awaiting_payment' AND payment_status = 'pending')
        OR (order_status = 'confirmed'        AND payment_status IN ('paid', 'refund_pending'))
        OR (order_status = 'cancelled'        AND payment_status IN ('expired', 'cancelled'))
        OR (order_status = 'refunded'         AND payment_status = 'refunded')
      ),
      CONSTRAINT orders_idempotency_uq UNIQUE (customer_id, idempotency_key)
    );
    -- A coupon is held while the order awaits payment and consumed once paid (not returned on refund).
    CREATE UNIQUE INDEX orders_coupon_single_use_uq ON orders (coupon_id)
      WHERE coupon_id IS NOT NULL
        AND payment_status IN ('pending', 'paid', 'refund_pending', 'refunded');
    CREATE INDEX orders_customer_list_idx ON orders (customer_id, created_at DESC, id DESC);
    CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE payment_status = 'pending';

    CREATE TABLE order_lines (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id          uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
      line_no           integer NOT NULL,
      product_id        text NOT NULL REFERENCES products (id),
      product_name      text NOT NULL,
      product_category  text,
      unit_price_minor  integer NOT NULL CHECK (unit_price_minor >= 0),
      quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      net_minor         integer NOT NULL CHECK (net_minor >= 0),
      discount_minor    integer NOT NULL CHECK (discount_minor >= 0),
      vat_minor         integer NOT NULL CHECK (vat_minor >= 0),
      total_minor       integer NOT NULL CHECK (total_minor >= 0),
      UNIQUE (order_id, product_id),
      UNIQUE (order_id, line_no)
    );

    CREATE TABLE payment_attempts (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id         uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
      outcome          text NOT NULL CHECK (outcome IN ('succeeded', 'declined', 'rejected')),
      reason           text,
      idempotency_key  text NOT NULL,
      request_hash     text NOT NULL,
      created_at       timestamptz NOT NULL DEFAULT now(),
      UNIQUE (order_id, idempotency_key)
    );
    CREATE UNIQUE INDEX payment_attempts_one_success_uq ON payment_attempts (order_id)
      WHERE outcome = 'succeeded';

    CREATE TABLE outbox (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind             text NOT NULL CHECK (kind IN ('order_confirmation', 'refund')),
      order_id         uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
      status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
      attempts         integer NOT NULL DEFAULT 0,
      next_attempt_at  timestamptz NOT NULL DEFAULT now(),
      locked_until     timestamptz,
      last_error       text,
      payload          jsonb NOT NULL,
      created_at       timestamptz NOT NULL DEFAULT now(),
      done_at          timestamptz,
      UNIQUE (order_id, kind)
    );
    CREATE INDEX outbox_due_idx ON outbox (next_attempt_at) WHERE status = 'pending';
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE outbox;
    DROP TABLE payment_attempts;
    DROP TABLE order_lines;
    DROP TABLE orders;
    DROP TABLE products;
    DROP TABLE coupons;
    DROP TABLE customers;
  `.execute(db);
}
