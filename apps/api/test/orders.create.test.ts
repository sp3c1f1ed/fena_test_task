import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrderView, QuoteView } from '@fena/shared';
import { buildApp } from '../src/app';
import { seed } from '../src/db/seed';
import { createTestDatabase, truncateAll } from './helpers';

const db = createTestDatabase(20);
const app = buildApp({ db, config: { ORDER_TTL_SECONDS: 600 } });
afterAll(async () => {
  await app.close();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await seed(db);
});

type Items = { productId: string; quantity: number }[];
interface Cart {
  email: string;
  items: Items;
  couponCode?: string;
}

const quote = (cart: Cart) => app.inject({ method: 'POST', url: '/quotes', payload: cart });

const create = (cart: Cart & { expectedTotalMinor: number }, key: string = randomUUID()) =>
  app.inject({
    method: 'POST',
    url: '/orders',
    payload: cart,
    headers: { 'idempotency-key': key },
  });

/** Quote, then order at the quoted total: what the UI does. */
async function order(cart: Cart, key?: string) {
  const q = await quote(cart);
  const expectedTotalMinor = q.statusCode === 200 ? q.json<QuoteView>().totalMinor : 0;
  return create({ ...cart, expectedTotalMinor }, key);
}

const stockOf = async (id: string) =>
  (
    await db
      .selectFrom('products')
      .select('in_stock')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  ).in_stock;
const orderCount = async () =>
  Number(
    (
      await db
        .selectFrom('orders')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow()
    ).n,
  );

const ALICE = 'alice@example.com';

describe('POST /quotes', () => {
  it('prices the cart without reserving stock or creating an order', async () => {
    const res = await quote({ email: ALICE, items: [{ productId: 'prod_cable', quantity: 3 }] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ currency: 'GBP', vatRateBps: 2000, totalMinor: 1199 });
    expect(await stockOf('prod_cable')).toBe(200);
    expect(await orderCount()).toBe(0);
  });
});

describe('POST /orders', () => {
  it('creates an order priced exactly as quoted, reserves stock and snapshots the lines', async () => {
    const cart = {
      email: ALICE,
      items: [{ productId: 'prod_desk', quantity: 2 }],
      couponCode: 'welcome10',
    };
    const q = (await quote(cart)).json<QuoteView>();
    const res = await create({ ...cart, expectedTotalMinor: q.totalMinor });

    expect(res.statusCode).toBe(201);
    const o = res.json<OrderView>();
    expect(o).toMatchObject({
      orderStatus: 'awaiting_payment',
      paymentStatus: 'pending',
      customer: { name: 'Alice Morgan', email: ALICE },
      coupon: { code: 'WELCOME10', discountBps: 1000, category: null },
      subtotalMinor: q.subtotalMinor,
      discountMinor: q.discountMinor,
      vatMinor: q.vatMinor,
      totalMinor: q.totalMinor,
    });
    expect(o.lines).toEqual(q.lines);
    expect(Date.parse(o.expiresAt) - Date.parse(o.createdAt)).toBe(600_000);
    expect(await stockOf('prod_desk')).toBe(3);

    // The order is a snapshot: a later price change does not alter it.
    await db
      .updateTable('products')
      .set({ price_gbp_minor: 1 })
      .where('id', '=', 'prod_desk')
      .execute();
    const reread = (await app.inject({ method: 'GET', url: `/orders/${o.id}` })).json<OrderView>();
    expect(reread.totalMinor).toBe(q.totalMinor);
  });

  it('finds the customer by email case-insensitively and uses their currency and country', async () => {
    const res = await order({
      email: '  CHLOE.dubois@example.COM ',
      items: [{ productId: 'prod_cable', quantity: 1 }],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ currency: 'EUR', deliveryCountry: 'GB', vatRateBps: 2000 });
  });

  it('refuses an order for an email with no customer', async () => {
    const res = await create({
      email: 'nobody@example.com',
      items: [{ productId: 'prod_desk', quantity: 1 }],
      expectedTotalMinor: 0,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('CUSTOMER_NOT_FOUND');
    expect(await orderCount()).toBe(0);
  });

  it('requires an Idempotency-Key header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/orders',
      payload: {
        email: ALICE,
        items: [{ productId: 'prod_desk', quantity: 1 }],
        expectedTotalMinor: 0,
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('refuses with 409 and the new quote when the total differs from the quoted one', async () => {
    const res = await create({
      email: ALICE,
      items: [{ productId: 'prod_desk', quantity: 1 }],
      expectedTotalMinor: 1,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('PRICE_CHANGED');
    expect(res.json().error.details.quote.totalMinor).toBe(29999);
    expect(await stockOf('prod_desk')).toBe(5);
    expect(await orderCount()).toBe(0);
  });

  it('rejects a product not sold in the customer currency', async () => {
    const res = await order({
      email: 'brian.oneill@example.ie',
      items: [{ productId: 'prod_mug', quantity: 1 }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('PRICE_UNAVAILABLE');
  });

  it('rejects unknown products and invalid quantities', async () => {
    expect(
      (await order({ email: ALICE, items: [{ productId: 'nope', quantity: 1 }] })).json().error
        .code,
    ).toBe('PRODUCT_NOT_FOUND');
    expect(
      (await order({ email: ALICE, items: [{ productId: 'prod_desk', quantity: 0 }] })).json().error
        .code,
    ).toBe('VALIDATION_FAILED');
    // Duplicates are merged, and the merged quantity is still bounded.
    const merged = await order({
      email: ALICE,
      items: [
        { productId: 'prod_cable', quantity: 60 },
        { productId: 'prod_cable', quantity: 60 },
      ],
    });
    expect(merged.json().error.code).toBe('INVALID_QUANTITY');
  });
});

describe('stock', () => {
  it('rejects a product that is out of stock and does not allow backorders', async () => {
    const res = await order({ email: ALICE, items: [{ productId: 'prod_monitor', quantity: 1 }] });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('OUT_OF_STOCK');
  });

  it('lets backorder products go negative', async () => {
    const res = await order({
      email: ALICE,
      items: [{ productId: 'prod_headphones', quantity: 3 }],
    });
    expect(res.statusCode).toBe(201);
    expect(await stockOf('prod_headphones')).toBe(-3);
  });

  it('a failed line rolls back the stock already reserved for other lines', async () => {
    // Cable sorts before lamp, so the cable is reserved first, then the lamp fails.
    const cart = {
      email: ALICE,
      items: [
        { productId: 'prod_cable', quantity: 5 },
        { productId: 'prod_lamp', quantity: 1 },
      ],
    };
    const { totalMinor } = (await quote(cart)).json<QuoteView>();
    await db.updateTable('products').set({ in_stock: 0 }).where('id', '=', 'prod_lamp').execute();

    const res = await create({ ...cart, expectedTotalMinor: totalMinor });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('OUT_OF_STOCK');
    expect(await stockOf('prod_cable')).toBe(200);
    expect(await orderCount()).toBe(0);
  });

  it('never oversells: 10 concurrent orders for the last lamp → exactly one succeeds', async () => {
    const cart = { email: ALICE, items: [{ productId: 'prod_lamp', quantity: 1 }] };
    const { totalMinor } = (await quote(cart)).json<QuoteView>();

    const results = await Promise.all(
      Array.from({ length: 10 }, () => create({ ...cart, expectedTotalMinor: totalMinor })),
    );

    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, ...Array(9).fill(422)]);
    expect(
      results
        .filter((r) => r.statusCode === 422)
        .every((r) => r.json().error.code === 'OUT_OF_STOCK'),
    ).toBe(true);
    expect(await stockOf('prod_lamp')).toBe(0);
    expect(await orderCount()).toBe(1);
  });

  it('concurrent multi-product orders in opposite item order neither deadlock nor oversell', async () => {
    // Desk has 5 in stock. Half the carts list desk first, half cable first.
    const forward = {
      email: ALICE,
      items: [
        { productId: 'prod_desk', quantity: 1 },
        { productId: 'prod_cable', quantity: 1 },
      ],
    };
    const backward = {
      email: ALICE,
      items: [
        { productId: 'prod_cable', quantity: 1 },
        { productId: 'prod_desk', quantity: 1 },
      ],
    };
    const { totalMinor } = (await quote(forward)).json<QuoteView>();

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        create({ ...(i % 2 ? forward : backward), expectedTotalMinor: totalMinor }),
      ),
    );

    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(5);
    expect(results.filter((r) => r.statusCode === 422)).toHaveLength(7);
    expect(results.some((r) => r.statusCode >= 500)).toBe(false);
    expect(await stockOf('prod_desk')).toBe(0);
    expect(await stockOf('prod_cable')).toBe(195);
  });
});

describe('idempotency', () => {
  const cart = { email: ALICE, items: [{ productId: 'prod_desk', quantity: 1 }] };

  it('a retried request with the same key returns the same order and reserves stock once', async () => {
    const key = randomUUID();
    const first = await order(cart, key);
    const second = await order(cart, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json().id).toBe(first.json().id);
    expect(await orderCount()).toBe(1);
    expect(await stockOf('prod_desk')).toBe(4);
  });

  it('concurrent duplicates (double click) create exactly one order', async () => {
    const key = randomUUID();
    const { totalMinor } = (await quote(cart)).json<QuoteView>();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => create({ ...cart, expectedTotalMinor: totalMinor }, key)),
    );

    expect(results.map((r) => r.statusCode)).toEqual(Array(5).fill(201));
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    expect(await orderCount()).toBe(1);
    expect(await stockOf('prod_desk')).toBe(4);
  });

  it('the same key with a different body is refused', async () => {
    const key = randomUUID();
    await order(cart, key);
    const res = await order({ ...cart, items: [{ productId: 'prod_desk', quantity: 2 }] }, key);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await orderCount()).toBe(1);
  });
});

describe('coupons', () => {
  const withCoupon = (couponCode: string, email = ALICE) => ({
    email,
    items: [{ productId: 'prod_desk', quantity: 1 }],
    couponCode,
  });

  it('a coupon can be held by only one order', async () => {
    expect((await order(withCoupon('WELCOME10'))).statusCode).toBe(201);
    const second = await order(withCoupon('WELCOME10'));
    expect(second.statusCode).toBe(422);
    expect(second.json().error.code).toBe('COUPON_IN_USE');
  });

  it('two concurrent orders with the same coupon → exactly one gets it', async () => {
    const cart = withCoupon('WELCOME10');
    const { totalMinor } = (await quote(cart)).json<QuoteView>();
    const results = await Promise.all([
      create({ ...cart, expectedTotalMinor: totalMinor }),
      create({ ...cart, expectedTotalMinor: totalMinor }),
    ]);

    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 422]);
    expect(results.find((r) => r.statusCode === 422)!.json().error.code).toBe('COUPON_IN_USE');
    // The losing order's stock reservation was rolled back with it.
    expect(await stockOf('prod_desk')).toBe(4);
  });

  it('coupons belong to a customer: the same code can be valid for one and expired for another', async () => {
    expect(
      (await order(withCoupon('WELCOME10', 'brian.oneill@example.ie'))).json().error.code,
    ).toBe('COUPON_EXPIRED');
    expect((await order(withCoupon('TECH12'))).json().error.code).toBe('COUPON_NOT_FOUND');
  });

  it('a 100% coupon creates a zero-total order', async () => {
    const res = await order(withCoupon('FREEBIE', 'dara@example.ie'));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      totalMinor: 0,
      vatMinor: 0,
      currency: 'GBP',
      vatRateBps: 2300,
    });
  });
});

describe('catalogue and customer lookup', () => {
  it('GET /customers/me lists only coupons the customer can use now', async () => {
    const before = await app.inject({ method: 'GET', url: `/customers/me?email=${ALICE}` });
    expect(before.json().availableCoupons.map((c: { code: string }) => c.code)).toEqual([
      'SOFA15',
      'WELCOME10',
    ]);

    await order(withCouponFor('WELCOME10'));
    const after = await app.inject({ method: 'GET', url: `/customers/me?email=${ALICE}` });
    expect(after.json().availableCoupons.map((c: { code: string }) => c.code)).toEqual(['SOFA15']);
  });

  it('GET /products shows price and availability in the requested currency', async () => {
    const res = await app.inject({ method: 'GET', url: '/products?currency=EUR' });
    const byId = Object.fromEntries(res.json().map((p: { id: string }) => [p.id, p]));
    expect(byId.prod_mug).toMatchObject({ priceMinor: null, available: false });
    expect(byId.prod_monitor).toMatchObject({ priceMinor: 20900, available: false });
    expect(byId.prod_headphones).toMatchObject({ inStock: 0, available: true });
    expect(byId.prod_chair).toMatchObject({ priceMinor: 6450, available: true });
  });
});

function withCouponFor(couponCode: string): Cart {
  return { email: ALICE, items: [{ productId: 'prod_desk', quantity: 1 }], couponCode };
}
