import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { seed } from '../src/db/seed';
import { createTestDatabase, truncateAll } from './helpers';

/** Database-level backstops: they hold even if application code has a bug. */
describe('schema constraints', () => {
  const db = createTestDatabase(2);
  beforeEach(async () => {
    await truncateAll(db);
    await seed(db);
  });
  afterAll(() => db.destroy());

  const setStock = (id: string, inStock: number) =>
    db.updateTable('products').set({ in_stock: inStock }).where('id', '=', id).execute();

  it('refuses negative stock for a product that does not allow backorders', async () => {
    await expect(setStock('prod_lamp', -1)).rejects.toThrow(/products_no_oversell/);
  });

  it('allows negative stock (backorders) when the product allows selling out of stock', async () => {
    await expect(setStock('prod_headphones', -3)).resolves.toBeDefined();
  });

  it('treats customer emails as case-insensitive and unique', async () => {
    await expect(
      db
        .insertInto('customers')
        .values({
          id: 'dup',
          name: 'Dup',
          email: 'chloe.dubois@example.com',
          delivery_country: 'GB',
          order_currency: 'GBP',
          completed_orders_count: 0,
          abandoned_orders_count: 0,
        })
        .execute(),
    ).rejects.toThrow(/customers_email_uq/);
  });
});
