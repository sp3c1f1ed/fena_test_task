import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { QuoteView } from '@fena/shared';
import { buildApp } from '../src/app';
import { seed } from '../src/db/seed';
import { createTestDatabase, truncateAll } from './helpers';

/**
 * Two API instances, each with its own connection pool, as two processes behind a load
 * balancer would be. All coordination goes through Postgres, so the guarantees hold across them.
 */
const dbA = createTestDatabase(10);
const dbB = createTestDatabase(10);
const apiA = buildApp({ db: dbA, config: { ORDER_TTL_SECONDS: 600 } });
const apiB = buildApp({ db: dbB, config: { ORDER_TTL_SECONDS: 600 } });
const instances = [apiA, apiB];
afterAll(async () => {
  await Promise.all([apiA.close(), apiB.close()]);
  await Promise.all([dbA.destroy(), dbB.destroy()]);
});
beforeEach(async () => {
  await truncateAll(dbA);
  await seed(dbA);
});

const cart = { email: 'alice@example.com', items: [{ productId: 'prod_lamp', quantity: 1 }] };

async function quotedTotal() {
  return (await apiA.inject({ method: 'POST', url: '/quotes', payload: cart })).json<QuoteView>()
    .totalMinor;
}
const create = (i: number, key: string, expectedTotalMinor: number) =>
  instances[i % 2]!.inject({
    method: 'POST',
    url: '/orders',
    payload: { ...cart, expectedTotalMinor },
    headers: { 'idempotency-key': key },
  });

describe('several API instances', () => {
  it('cannot oversell the last unit across instances', async () => {
    const total = await quotedTotal();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => create(i, randomUUID(), total)),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const lamp = await dbA
      .selectFrom('products')
      .select('in_stock')
      .where('id', '=', 'prod_lamp')
      .executeTakeFirstOrThrow();
    expect(lamp.in_stock).toBe(0);
  });

  it('a retried request landing on another instance returns the same order', async () => {
    const total = await quotedTotal();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => create(i, key, total)));
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
  });

  it('payments for one order arriving at both instances succeed once', async () => {
    const order = (await create(0, randomUUID(), await quotedTotal())).json();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        instances[i % 2]!.inject({
          method: 'POST',
          url: `/orders/${order.id}/payment-attempts`,
          payload: { outcome: 'succeeded' },
          headers: { 'idempotency-key': randomUUID() },
        }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const outbox = await dbA
      .selectFrom('outbox')
      .selectAll()
      .where('order_id', '=', order.id)
      .execute();
    expect(outbox).toHaveLength(1);
  });
});
