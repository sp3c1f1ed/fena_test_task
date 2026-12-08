import type { ColumnType, Generated, Selectable } from 'kysely';
import type {
  Category,
  Country,
  Currency,
  OrderStatus,
  PaymentOutcome,
  PaymentStatus,
} from '@fena/shared';

/** timestamptz: read as Date, written as Date or SQL expression. */
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type GeneratedTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface CustomersTable {
  id: string;
  name: string;
  email: string;
  delivery_country: Country;
  order_currency: Currency;
  completed_orders_count: number;
  abandoned_orders_count: number;
}

export interface CouponsTable {
  id: Generated<string>;
  customer_id: string;
  code: string;
  expired: boolean;
  discount_bps: number;
  category: Category | null;
}

export interface ProductsTable {
  id: string;
  name: string;
  short_description: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: Category | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
}

export interface OrdersTable {
  id: Generated<string>;
  customer_id: string;
  customer_name: string;
  customer_email: string;
  delivery_country: Country;
  currency: Currency;
  vat_rate_bps: number;
  coupon_id: string | null;
  coupon_code: string | null;
  coupon_discount_bps: number | null;
  coupon_category: Category | null;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
  order_status: OrderStatus;
  payment_status: PaymentStatus;
  expires_at: Timestamp;
  paid_at: Timestamp | null;
  cancelled_at: Timestamp | null;
  refund_requested_at: Timestamp | null;
  refunded_at: Timestamp | null;
  refund_idempotency_key: ColumnType<string | null, string | null | undefined, string | null>;
  idempotency_key: string;
  request_hash: string;
  created_at: GeneratedTimestamp;
  updated_at: GeneratedTimestamp;
}

export interface OrderLinesTable {
  id: Generated<string>;
  order_id: string;
  line_no: number;
  product_id: string;
  product_name: string;
  product_category: Category | null;
  unit_price_minor: number;
  quantity: number;
  net_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
}

export interface PaymentAttemptsTable {
  id: Generated<string>;
  order_id: string;
  outcome: PaymentOutcome;
  reason: string | null;
  idempotency_key: string;
  request_hash: string;
  created_at: GeneratedTimestamp;
}

export interface OutboxTable {
  id: Generated<string>;
  kind: 'order_confirmation' | 'refund';
  order_id: string;
  status: ColumnType<
    'pending' | 'done' | 'failed',
    'pending' | 'done' | 'failed' | undefined,
    'pending' | 'done' | 'failed'
  >;
  attempts: Generated<number>;
  next_attempt_at: GeneratedTimestamp;
  locked_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  last_error: ColumnType<string | null, string | null | undefined, string | null>;
  payload: ColumnType<unknown, string, string>;
  created_at: GeneratedTimestamp;
  done_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  lease_token: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface SentEmailsTable {
  id: Generated<string>;
  idempotency_key: string;
  to_address: string;
  subject: string;
  body: string;
  sent_at: GeneratedTimestamp;
}

export interface DB {
  customers: CustomersTable;
  coupons: CouponsTable;
  products: ProductsTable;
  orders: OrdersTable;
  order_lines: OrderLinesTable;
  payment_attempts: PaymentAttemptsTable;
  outbox: OutboxTable;
  sent_emails: SentEmailsTable;
}

export type Customer = Selectable<CustomersTable>;
export type Product = Selectable<ProductsTable>;
