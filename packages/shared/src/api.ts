import { z } from 'zod';
import type {
  Category,
  Country,
  Currency,
  OrderStatus,
  PaymentOutcome,
  PaymentStatus,
} from './domain';
import type { PricedLine, PricingCoupon } from './pricing';
import { MAX_LINES, MAX_QUANTITY_PER_LINE } from './pricing';

export const Email = z.string().trim().toLowerCase().pipe(z.email());

export const OrderItemInput = z.strictObject({
  productId: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_LINE),
});

export const QuoteRequest = z.strictObject({
  email: Email,
  items: z.array(OrderItemInput).min(1).max(MAX_LINES),
  couponCode: z.string().trim().min(1).max(64).optional(),
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const CreateOrderRequest = QuoteRequest.extend({
  /** Total the customer saw on the quote; the order is refused if the server's total differs. */
  expectedTotalMinor: z.number().int().nonnegative(),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const IdempotencyKey = z.string().trim().min(8).max(128);

export interface CustomerView {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  /** Coupons the customer can apply now: not expired, not held or used by another order. */
  availableCoupons: PricingCoupon[];
}

export interface ProductView {
  id: string;
  name: string;
  shortDescription: string;
  category: Category | null;
  currency: Currency;
  /** null: not sold in this currency. */
  priceMinor: number | null;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  /** Has a price in this currency and stock (or allows backorders). */
  available: boolean;
}

export interface QuoteView {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  coupon: PricingCoupon | null;
  lines: PricedLine[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export const PaymentAttemptRequest = z.strictObject({
  /** Simulated provider result. In production this comes from the provider, not the client. */
  outcome: z.enum(['succeeded', 'declined']),
});
export type PaymentAttemptRequest = z.infer<typeof PaymentAttemptRequest>;

/** Actions the server allows on an order in its current state; the UI only renders these. */
export type OrderAction = 'pay' | 'cancel' | 'request_refund' | 'resend_confirmation';

export interface PaymentAttemptView {
  id: string;
  outcome: PaymentOutcome;
  reason: string | null;
  createdAt: string;
}

export interface ConfirmationEmailView {
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  sentAt: string | null;
  /** What the simulated provider delivered; null until sent. */
  content: { to: string; subject: string; body: string } | null;
}

/** Progress of an asynchronous refund. Refunds are retried until the provider accepts them. */
export interface RefundView {
  status: 'pending' | 'done';
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
}

export interface OrderView extends QuoteView {
  id: string;
  /**
   * Effective statuses: an order past its deadline shows as cancelled/expired even if the
   * worker has not processed it yet.
   */
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  availableActions: OrderAction[];
  customer: { name: string; email: string };
  paymentAttempts: PaymentAttemptView[];
  confirmationEmail: ConfirmationEmailView | null;
  refund: RefundView | null;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  refundRequestedAt: string | null;
  refundedAt: string | null;
  /** Server clock when this view was built, so the UI countdown is not skewed by the client's clock. */
  serverTime: string;
}

export interface OrderSummary {
  id: string;
  createdAt: string;
  expiresAt: string;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  totalMinor: number;
  itemCount: number;
}

export interface OrderListView {
  items: OrderSummary[];
  nextCursor: string | null;
}
