import { z } from 'zod';
import { Category, Country, Currency } from './domain';

/** Integer amount in minor currency units (pence, cents). */
const MinorAmount = z.number().int().nonnegative();

/**
 * A percentage with at most two decimal places, so it converts exactly to basis points.
 * 0 is excluded: a 0% coupon is not a discount.
 */
const Percentage = z
  .number()
  .gt(0)
  .lte(100)
  .refine((p) => Math.abs(p * 100 - Math.round(p * 100)) < 1e-9, {
    message: 'at most two decimal places',
  });

export const SeedDiscountCoupon = z.strictObject({
  code: z.string().trim().min(1),
  expired: z.boolean(),
  discountPercentage: Percentage,
  category: Category.nullable(),
});

export const SeedCustomer = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.string().email(),
  deliveryCountry: Country,
  orderCurrency: Currency,
  completedOrdersCount: z.number().int().nonnegative(),
  abandonedOrdersCount: z.number().int().nonnegative(),
  discountCoupons: z.array(SeedDiscountCoupon),
});
export type SeedCustomer = z.infer<typeof SeedCustomer>;

/** Prices are minor units, VAT exclusive. */
export const SeedProduct = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  shortDescription: z.string(),
  inStock: z.number().int(),
  allowSellingWhenOutOfStock: z.boolean(),
  category: Category.nullable(),
  priceList: z.strictObject({
    gbpMinor: MinorAmount.optional(),
    eurMinor: MinorAmount.optional(),
  }),
});
export type SeedProduct = z.infer<typeof SeedProduct>;

export function percentToBps(percentage: number): number {
  return Math.round(percentage * 100);
}
