import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SeedDiscountCoupon, SeedProduct, percentToBps } from '@fena/shared';
import { readSeedFiles, seed } from '../src/db/seed';
import { createTestDatabase, truncateAll } from './helpers';

describe('seed files', () => {
  it('match the customer and product schemas', async () => {
    const { customers, products } = await readSeedFiles();
    expect(customers.length).toBeGreaterThan(0);
    expect(products.length).toBeGreaterThan(0);
  });

  it('reject non-integer minor amounts and unknown fields', () => {
    const base = {
      id: 'p',
      name: 'n',
      shortDescription: '',
      inStock: 1,
      allowSellingWhenOutOfStock: false,
      category: null,
    };
    expect(SeedProduct.safeParse({ ...base, priceList: { gbpMinor: 9.99 } }).success).toBe(false);
    expect(SeedProduct.safeParse({ ...base, priceList: {}, extra: 1 }).success).toBe(false);
    expect(SeedProduct.safeParse({ ...base, priceList: {} }).success).toBe(true);
  });

  it('accept percentages with up to two decimals and convert them exactly to basis points', () => {
    const coupon = (discountPercentage: number) =>
      SeedDiscountCoupon.safeParse({
        code: 'X',
        expired: false,
        discountPercentage,
        category: null,
      });
    expect(coupon(12.5).success).toBe(true);
    expect(coupon(12.345).success).toBe(false);
    expect(coupon(0).success).toBe(false);
    expect(coupon(100.01).success).toBe(false);
    expect(percentToBps(12.5)).toBe(1250);
    expect(percentToBps(0.07)).toBe(7);
  });
});

describe('seeding the database', () => {
  const db = createTestDatabase(2);
  beforeEach(() => truncateAll(db));
  afterAll(() => db.destroy());

  it('is idempotent and never overwrites live rows', async () => {
    await seed(db);
    await db.updateTable('products').set({ in_stock: 0 }).where('id', '=', 'prod_desk').execute();
    await seed(db);

    const counts = await db
      .selectFrom('customers')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    const { customers } = await readSeedFiles();
    expect(Number(counts.n)).toBe(customers.length);

    const desk = await db
      .selectFrom('products')
      .select('in_stock')
      .where('id', '=', 'prod_desk')
      .executeTakeFirstOrThrow();
    expect(desk.in_stock).toBe(0);
  });

  it('stores coupon percentages as basis points', async () => {
    await seed(db);
    const tech = await db
      .selectFrom('coupons')
      .select('discount_bps')
      .where('customer_id', '=', 'cus_brian')
      .where('code', '=', 'TECH12')
      .executeTakeFirstOrThrow();
    expect(tech.discount_bps).toBe(1250);
  });
});
