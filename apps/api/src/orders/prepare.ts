import { mergeItems, priceOrder, type PricedOrder, type QuoteRequest } from '@fena/shared';
import type { Database } from '../db/database';
import type { Customer, Product } from '../db/schema';
import { findEligibleCoupon, type EligibleCoupon } from '../customers/repository';
import { findProducts, toPricingProduct } from '../products/repository';
import { unprocessable } from '../http/errors';

export interface PreparedOrder {
  priced: PricedOrder;
  coupon: EligibleCoupon | null;
  products: Map<string, Product>;
}

/**
 * The single path from a request to priced lines, used by both quote and create, so the
 * customer is quoted exactly what they will be charged.
 */
export async function prepareOrder(
  db: Database,
  customer: Customer,
  request: Pick<QuoteRequest, 'items' | 'couponCode'>,
): Promise<PreparedOrder> {
  const items = mergeItems(request.items);
  const products = await findProducts(
    db,
    items.map((i) => i.productId),
  );
  const missing = items.find((i) => !products.has(i.productId));
  if (missing) {
    throw unprocessable('PRODUCT_NOT_FOUND', `Unknown product ${missing.productId}.`, {
      productId: missing.productId,
    });
  }

  const coupon = request.couponCode
    ? await findEligibleCoupon(db, customer.id, request.couponCode)
    : null;

  const priced = priceOrder({
    currency: customer.order_currency,
    deliveryCountry: customer.delivery_country,
    coupon: coupon && {
      code: coupon.code,
      discountBps: coupon.discountBps,
      category: coupon.category,
    },
    lines: items.map((i) => ({
      product: toPricingProduct(products.get(i.productId)!),
      quantity: i.quantity,
    })),
  });

  return { priced, coupon, products };
}

/** Read-only stock check for quotes. Order creation relies on `reserveStock` instead. */
export function assertStockAvailable(prepared: PreparedOrder) {
  for (const line of prepared.priced.lines) {
    const p = prepared.products.get(line.productId)!;
    if (!p.allow_selling_when_out_of_stock && p.in_stock < line.quantity) {
      throw outOfStock(line.productId, line.name);
    }
  }
}

export const outOfStock = (productId: string, name: string) =>
  unprocessable('OUT_OF_STOCK', `Not enough ${name} in stock.`, { productId });
