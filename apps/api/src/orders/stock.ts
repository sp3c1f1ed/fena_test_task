import type { PricedLine } from '@fena/shared';
import type { Database } from '../db/database';
import { byLockOrder } from './lock';
import { outOfStock } from './prepare';

/**
 * Reserves stock for every line inside the caller's transaction.
 *
 * Each line is one conditional UPDATE: it decrements only if enough stock is left or the
 * product allows backorders. Postgres row locks serialise concurrent orders for the same
 * product, and the condition is re-checked after the lock, so stock cannot be oversold.
 * Lines are locked in `byLockOrder` order, shared with expiry, so two transactions never wait on
 * each other in a cycle.
 */
export async function reserveStock(trx: Database, lines: PricedLine[]): Promise<void> {
  const sorted = [...lines].sort((a, b) => byLockOrder(a.productId, b.productId));
  for (const line of sorted) {
    const updated = await trx
      .updateTable('products')
      .set((eb) => ({ in_stock: eb('in_stock', '-', line.quantity) }))
      .where('id', '=', line.productId)
      .where((eb) =>
        eb.or([
          eb('allow_selling_when_out_of_stock', '=', true),
          eb('in_stock', '>=', line.quantity),
        ]),
      )
      .returning('id')
      .executeTakeFirst();
    if (!updated) throw outOfStock(line.productId, line.name);
  }
}
