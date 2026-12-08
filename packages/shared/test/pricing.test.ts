import { describe, expect, it } from 'vitest';
import {
  applyBps,
  mergeItems,
  priceOrder,
  PricingError,
  type PricingCoupon,
  type PricingInput,
  type PricingProduct,
} from '../src/pricing';

// Products mirror seed/products.json; expected values are worked out by hand in comments.
const desk: PricingProduct = {
  id: 'prod_desk',
  name: 'Desk',
  category: 'furniture',
  prices: { GBP: 24999, EUR: 28999 },
};
const cable: PricingProduct = {
  id: 'prod_cable',
  name: 'Cable',
  category: 'electronics',
  prices: { GBP: 333, EUR: 389 },
};
const giftwrap: PricingProduct = {
  id: 'prod_giftwrap',
  name: 'Gift Wrap',
  category: null,
  prices: { GBP: 199, EUR: 249 },
};
const mug: PricingProduct = { id: 'prod_mug', name: 'Mug', category: null, prices: { GBP: 1250 } };
const chair: PricingProduct = {
  id: 'prod_chair',
  name: 'Chair',
  category: 'furniture',
  prices: { EUR: 6450 },
};

const WELCOME10: PricingCoupon = { code: 'WELCOME10', discountBps: 1000, category: null };
const SOFA15: PricingCoupon = { code: 'SOFA15', discountBps: 1500, category: 'furniture' };
const TECH12: PricingCoupon = { code: 'TECH12', discountBps: 1250, category: 'electronics' };
const FREEBIE: PricingCoupon = { code: 'FREEBIE', discountBps: 10000, category: null };

const input = (overrides: Partial<PricingInput>): PricingInput => ({
  currency: 'GBP',
  deliveryCountry: 'GB',
  lines: [],
  coupon: null,
  ...overrides,
});

const pricingError = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof PricingError) return err;
    throw err;
  }
  throw new Error('expected a PricingError');
};

describe('applyBps (round half up, integer only)', () => {
  it('rounds .5 up and below .5 down', () => {
    expect(applyBps(50, 2300)).toBe(12); // 11.5  → 12
    expect(applyBps(4, 1250)).toBe(1); //   0.5  → 1 (banker's rounding would give 0)
    expect(applyBps(999, 2000)).toBe(200); // 199.8 → 200
    expect(applyBps(389, 2300)).toBe(89); //  89.47 → 89
  });

  it('is exact for amounts where floating point would drift', () => {
    // 0.1 + 0.2 style errors: 1005 × 0.1 = 100.49999… in floats, exactly 100.5 here.
    expect(applyBps(1005, 1000)).toBe(101);
  });
});

describe('priceOrder', () => {
  it('charges GB VAT (20%) on a GBP order', () => {
    // 3 × 333 = 999 net; VAT 199.8 → 200; total 1199
    const q = priceOrder(input({ lines: [{ product: cable, quantity: 3 }] }));
    expect(q.vatRateBps).toBe(2000);
    expect(q).toMatchObject({
      subtotalMinor: 999,
      discountMinor: 0,
      vatMinor: 200,
      totalMinor: 1199,
    });
  });

  it('charges VAT of the delivery country, independent of the currency', () => {
    // Chloe: GB delivery, EUR currency → EUR price, 20% VAT. 389 net; VAT 77.8 → 78
    const gbEur = priceOrder(
      input({ currency: 'EUR', deliveryCountry: 'GB', lines: [{ product: cable, quantity: 1 }] }),
    );
    expect(gbEur).toMatchObject({
      currency: 'EUR',
      vatRateBps: 2000,
      vatMinor: 78,
      totalMinor: 467,
    });

    // Dara: IE delivery, GBP currency → GBP price, 23% VAT. 333 net; VAT 76.59 → 77
    const ieGbp = priceOrder(
      input({ currency: 'GBP', deliveryCountry: 'IE', lines: [{ product: cable, quantity: 1 }] }),
    );
    expect(ieGbp).toMatchObject({
      currency: 'GBP',
      vatRateBps: 2300,
      vatMinor: 77,
      totalMinor: 410,
    });
  });

  it('applies VAT after the discount', () => {
    // Desk 24999; 10% = 2499.9 → 2500; taxable 22499; VAT 4499.8 → 4500; total 26999
    const q = priceOrder(input({ lines: [{ product: desk, quantity: 1 }], coupon: WELCOME10 }));
    expect(q).toMatchObject({
      subtotalMinor: 24999,
      discountMinor: 2500,
      vatMinor: 4500,
      totalMinor: 26999,
    });
  });

  it('applies a category coupon only to lines in that category, per-line rounding', () => {
    // Brian, IE/EUR, TECH12 (12.5% electronics):
    //  cable ×2: net 778, discount 97.25 → 97, VAT 681 × 23% = 156.63 → 157, total 838
    //  gift wrap: net 249, discount 0,          VAT 57.27 → 57,              total 306
    //  chair:     net 6450, discount 0,         VAT 1483.5 → 1484 (half up), total 7934
    const q = priceOrder(
      input({
        currency: 'EUR',
        deliveryCountry: 'IE',
        coupon: TECH12,
        lines: [
          { product: cable, quantity: 2 },
          { product: giftwrap, quantity: 1 },
          { product: chair, quantity: 1 },
        ],
      }),
    );
    expect(q.lines.map((l) => [l.discountMinor, l.vatMinor, l.totalMinor])).toEqual([
      [97, 157, 838],
      [0, 57, 306],
      [0, 1484, 7934],
    ]);
    expect(q).toMatchObject({
      subtotalMinor: 7477,
      discountMinor: 97,
      vatMinor: 1698,
      totalMinor: 9078,
    });
  });

  it('allows a 100% coupon, giving a zero total with zero VAT', () => {
    const q = priceOrder(
      input({ deliveryCountry: 'IE', lines: [{ product: desk, quantity: 1 }], coupon: FREEBIE }),
    );
    expect(q).toMatchObject({
      subtotalMinor: 24999,
      discountMinor: 24999,
      vatMinor: 0,
      totalMinor: 0,
    });
  });

  it('rejects a category coupon when no line is in that category', () => {
    const err = pricingError(() =>
      priceOrder(input({ lines: [{ product: cable, quantity: 1 }], coupon: SOFA15 })),
    );
    expect(err.code).toBe('COUPON_NOT_APPLICABLE');
  });

  it('rejects a product with no price in the order currency', () => {
    const err = pricingError(() =>
      priceOrder(
        input({
          currency: 'EUR',
          lines: [
            { product: desk, quantity: 1 },
            { product: mug, quantity: 1 },
          ],
        }),
      ),
    );
    expect(err.code).toBe('PRICE_UNAVAILABLE');
    expect(err.productId).toBe('prod_mug');
  });

  it('rejects empty orders, bad quantities and duplicate lines', () => {
    expect(pricingError(() => priceOrder(input({ lines: [] }))).code).toBe('EMPTY_ORDER');
    expect(
      pricingError(() => priceOrder(input({ lines: [{ product: cable, quantity: 0 }] }))).code,
    ).toBe('INVALID_QUANTITY');
    expect(
      pricingError(() => priceOrder(input({ lines: [{ product: cable, quantity: 1.5 }] }))).code,
    ).toBe('INVALID_QUANTITY');
    expect(
      pricingError(() => priceOrder(input({ lines: [{ product: cable, quantity: 100 }] }))).code,
    ).toBe('INVALID_QUANTITY');
    expect(
      pricingError(() =>
        priceOrder(
          input({
            lines: [
              { product: cable, quantity: 1 },
              { product: cable, quantity: 2 },
            ],
          }),
        ),
      ).code,
    ).toBe('DUPLICATE_PRODUCT');
  });

  it('rejects totals that would overflow the stored integer', () => {
    const gold: PricingProduct = {
      id: 'gold',
      name: 'Gold',
      category: null,
      prices: { GBP: 2_000_000_000 },
    };
    expect(
      pricingError(() => priceOrder(input({ lines: [{ product: gold, quantity: 2 }] }))).code,
    ).toBe('ORDER_TOO_LARGE');
  });

  it('keeps its invariants over many generated orders', () => {
    // Small deterministic PRNG so failures are reproducible.
    let seed = 42;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % max;
    };
    const catalogue = [desk, cable, giftwrap, mug, chair];
    const coupons = [null, WELCOME10, SOFA15, TECH12, FREEBIE];

    for (let i = 0; i < 2000; i++) {
      const currency = rand(2) ? 'GBP' : 'EUR';
      const products = catalogue.filter((p) => p.prices[currency] !== undefined && rand(2));
      if (products.length === 0) continue;
      const coupon = coupons[rand(coupons.length)] ?? null;
      if (coupon?.category && !products.some((p) => p.category === coupon.category)) continue;

      const q = priceOrder({
        currency,
        deliveryCountry: rand(2) ? 'GB' : 'IE',
        coupon,
        lines: products.map((product) => ({ product, quantity: 1 + rand(99) })),
      });

      expect(q.totalMinor).toBe(q.subtotalMinor - q.discountMinor + q.vatMinor);
      for (const l of q.lines) {
        expect(Number.isInteger(l.totalMinor)).toBe(true);
        expect(l.discountMinor).toBeGreaterThanOrEqual(0);
        expect(l.discountMinor).toBeLessThanOrEqual(l.netMinor);
        expect(l.totalMinor).toBe(l.netMinor - l.discountMinor + l.vatMinor);
      }
      expect(q.lines.reduce((a, l) => a + l.totalMinor, 0)).toBe(q.totalMinor);
    }
  });
});

describe('mergeItems', () => {
  it('merges repeated products into one line, keeping first-seen order', () => {
    expect(
      mergeItems([
        { productId: 'a', quantity: 1 },
        { productId: 'b', quantity: 2 },
        { productId: 'a', quantity: 3 },
      ]),
    ).toEqual([
      { productId: 'a', quantity: 4 },
      { productId: 'b', quantity: 2 },
    ]);
  });
});
