import { z } from 'zod';

export const Country = z.enum(['GB', 'IE']);
export type Country = z.infer<typeof Country>;

export const Currency = z.enum(['GBP', 'EUR']);
export type Currency = z.infer<typeof Currency>;

export const Category = z.enum(['furniture', 'electronics']);
export type Category = z.infer<typeof Category>;

export const OrderStatus = z.enum(['awaiting_payment', 'confirmed', 'cancelled', 'refunded']);
export type OrderStatus = z.infer<typeof OrderStatus>;

export const PaymentStatus = z.enum([
  'pending',
  'paid',
  'expired',
  'cancelled',
  'refund_pending',
  'refunded',
]);
export type PaymentStatus = z.infer<typeof PaymentStatus>;

/** rejected: the order could no longer be paid (expired, cancelled or already paid). */
export type PaymentOutcome = 'succeeded' | 'declined' | 'rejected';
