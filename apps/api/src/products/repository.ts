import type { Currency, PricingProduct, ProductView } from '@fena/shared';
import type { Database } from '../db/database';
import type { Product } from '../db/schema';

export function toPricingProduct(p: Product): PricingProduct {
  return {
    id: p.id,
    name: p.name,
    category: p.category,
    prices: {
      ...(p.price_gbp_minor !== null && { GBP: p.price_gbp_minor }),
      ...(p.price_eur_minor !== null && { EUR: p.price_eur_minor }),
    },
  };
}

export function toProductView(p: Product, currency: Currency): ProductView {
  const priceMinor = currency === 'GBP' ? p.price_gbp_minor : p.price_eur_minor;
  return {
    id: p.id,
    name: p.name,
    shortDescription: p.short_description,
    category: p.category,
    currency,
    priceMinor,
    inStock: p.in_stock,
    allowSellingWhenOutOfStock: p.allow_selling_when_out_of_stock,
    available: priceMinor !== null && (p.in_stock > 0 || p.allow_selling_when_out_of_stock),
  };
}

export async function listProducts(db: Database): Promise<Product[]> {
  return db.selectFrom('products').selectAll().orderBy('name').execute();
}

export async function findProducts(db: Database, ids: string[]): Promise<Map<string, Product>> {
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom('products').selectAll().where('id', 'in', ids).execute();
  return new Map(rows.map((p) => [p.id, p]));
}
