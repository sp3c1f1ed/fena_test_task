import type { Category, Country, Currency } from './domain';

/**
 * Standard VAT rates in basis points, checked 2026-12-08:
 * GB 20% (GOV.UK), IE 23% (Revenue.ie). Snapshotted on every order.
 */
export const VAT_RATES_BPS: Readonly<Record<Country, number>> = { GB: 2000, IE: 2300 };

export const MAX_QUANTITY_PER_LINE = 99;
export const MAX_LINES = 20;
/** Order amounts are stored as Postgres `integer`. */
export const MAX_ORDER_TOTAL_MINOR = 2_147_483_647;

export interface PricingProduct {
  id: string;
  name: string;
  category: Category | null;
  /** VAT-exclusive prices in minor units; a missing currency means "not sold in it". */
  prices: Partial<Record<Currency, number>>;
}

export interface PricingCoupon {
  code: string;
  discountBps: number;
  /** null: applies to every line; otherwise only to lines of this category. */
  category: Category | null;
}

export interface PricingInput {
  currency: Currency;
  deliveryCountry: Country;
  lines: { product: PricingProduct; quantity: number }[];
  coupon: PricingCoupon | null;
}

export interface PricedLine {
  productId: string;
  name: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
  netMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface PricedOrder {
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

export type PricingErrorCode =
  | 'EMPTY_ORDER'
  | 'TOO_MANY_LINES'
  | 'INVALID_QUANTITY'
  | 'DUPLICATE_PRODUCT'
  | 'PRICE_UNAVAILABLE'
  | 'COUPON_NOT_APPLICABLE'
  | 'ORDER_TOO_LARGE';

export class PricingError extends Error {
  constructor(
    readonly code: PricingErrorCode,
    message: string,
    readonly productId?: string,
  ) {
    super(message);
    this.name = 'PricingError';
  }
}

/** round(amount × bps / 10 000), half up. Exact: integer maths in BigInt, no floats. */
export function applyBps(amountMinor: number, bps: number): number {
  const n = BigInt(amountMinor) * BigInt(bps);
  return Number((n * 2n + 10_000n) / 20_000n);
}

/**
 * The only place order amounts are calculated.
 *
 * Per line: net = unit × qty; discount = net × coupon% (if the coupon covers the line);
 * VAT = (net − discount) × VAT%; each rounded half up to the minor unit.
 * Order totals are sums of the lines, so the lines always add up to what is charged.
 */
export function priceOrder(input: PricingInput): PricedOrder {
  const { currency, deliveryCountry, coupon } = input;
  if (input.lines.length === 0)
    throw new PricingError('EMPTY_ORDER', 'An order needs at least one product.');
  if (input.lines.length > MAX_LINES) {
    throw new PricingError(
      'TOO_MANY_LINES',
      `An order can contain at most ${MAX_LINES} different products.`,
    );
  }

  const vatRateBps = VAT_RATES_BPS[deliveryCountry];
  const seen = new Set<string>();

  const lines = input.lines.map(({ product, quantity }): PricedLine => {
    if (seen.has(product.id)) {
      throw new PricingError('DUPLICATE_PRODUCT', `${product.name} appears twice.`, product.id);
    }
    seen.add(product.id);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_LINE) {
      throw new PricingError(
        'INVALID_QUANTITY',
        `Quantity of ${product.name} must be 1–${MAX_QUANTITY_PER_LINE}.`,
        product.id,
      );
    }
    const unitPriceMinor = product.prices[currency];
    if (unitPriceMinor === undefined) {
      throw new PricingError(
        'PRICE_UNAVAILABLE',
        `${product.name} is not sold in ${currency}.`,
        product.id,
      );
    }

    const netMinor = unitPriceMinor * quantity;
    const covered =
      coupon !== null && (coupon.category === null || coupon.category === product.category);
    const discountMinor = covered ? applyBps(netMinor, coupon.discountBps) : 0;
    const vatMinor = applyBps(netMinor - discountMinor, vatRateBps);
    return {
      productId: product.id,
      name: product.name,
      category: product.category,
      unitPriceMinor,
      quantity,
      netMinor,
      discountMinor,
      vatMinor,
      totalMinor: netMinor - discountMinor + vatMinor,
    };
  });

  if (coupon?.category && !lines.some((l) => l.category === coupon.category)) {
    throw new PricingError(
      'COUPON_NOT_APPLICABLE',
      `Coupon ${coupon.code} only applies to ${coupon.category} products.`,
    );
  }

  const sum = (pick: (l: PricedLine) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  const order: PricedOrder = {
    currency,
    deliveryCountry,
    vatRateBps,
    coupon,
    lines,
    subtotalMinor: sum((l) => l.netMinor),
    discountMinor: sum((l) => l.discountMinor),
    vatMinor: sum((l) => l.vatMinor),
    totalMinor: sum((l) => l.totalMinor),
  };
  if (order.subtotalMinor + order.vatMinor > MAX_ORDER_TOTAL_MINOR) {
    throw new PricingError('ORDER_TOO_LARGE', 'Order total exceeds the supported maximum.');
  }
  return order;
}

/** Merges repeated products in a request into one line each, preserving first-seen order. */
export function mergeItems<T extends { productId: string; quantity: number }>(items: T[]): T[] {
  const merged = new Map<string, T>();
  for (const item of items) {
    const prev = merged.get(item.productId);
    merged.set(
      item.productId,
      prev ? { ...prev, quantity: prev.quantity + item.quantity } : { ...item },
    );
  }
  return [...merged.values()];
}
