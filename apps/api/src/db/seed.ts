import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { SeedCustomer, SeedProduct, percentToBps } from '@fena/shared';
import type { Database } from './database';

const SEED_DIR = resolve(import.meta.dirname, '../../../../seed');

export async function readSeedFiles() {
  const [customers, products] = await Promise.all([
    readFile(resolve(SEED_DIR, 'customers.json'), 'utf8'),
    readFile(resolve(SEED_DIR, 'products.json'), 'utf8'),
  ]);
  return {
    customers: z.array(SeedCustomer).parse(JSON.parse(customers)),
    products: z.array(SeedProduct).parse(JSON.parse(products)),
  };
}

/**
 * Inserts seed rows that are not there yet. Existing rows are never overwritten, so
 * re-running the seed cannot reset stock or counters that live orders depend on.
 * Use `db:reset` for a clean database.
 */
export async function seed(db: Database) {
  const { customers, products } = await readSeedFiles();

  await db.transaction().execute(async (trx) => {
    for (const c of customers) {
      await trx
        .insertInto('customers')
        .values({
          id: c.id,
          name: c.name,
          email: c.email.trim(),
          delivery_country: c.deliveryCountry,
          order_currency: c.orderCurrency,
          completed_orders_count: c.completedOrdersCount,
          abandoned_orders_count: c.abandonedOrdersCount,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();

      for (const coupon of c.discountCoupons) {
        await trx
          .insertInto('coupons')
          .values({
            customer_id: c.id,
            code: coupon.code,
            expired: coupon.expired,
            discount_bps: percentToBps(coupon.discountPercentage),
            category: coupon.category,
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
    }

    for (const p of products) {
      await trx
        .insertInto('products')
        .values({
          id: p.id,
          name: p.name,
          short_description: p.shortDescription,
          in_stock: p.inStock,
          allow_selling_when_out_of_stock: p.allowSellingWhenOutOfStock,
          category: p.category,
          price_gbp_minor: p.priceList.gbpMinor ?? null,
          price_eur_minor: p.priceList.eurMinor ?? null,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  });

  return { customers: customers.length, products: products.length };
}
