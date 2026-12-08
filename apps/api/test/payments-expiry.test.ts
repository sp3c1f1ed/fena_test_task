import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrderListView, OrderView, QuoteView } from '@fena/shared';
import { buildApp } from '../src/app';
import { seed } from '../src/db/seed';
import { expireOverdueOrders } from '../src/orders/transitions';
import { expireOrdersJob } from '../src/worker/jobs';
import { createTestDatabase, truncateAll } from './helpers';

const db = createTestDatabase(30);
const app = buildApp({ db, config: { ORDER_TTL_SECONDS: 600 } });
const silent = pino({ level: 'silent' });
afterAll(async () => {
  await app.close();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await seed(db);
});

const ALICE = 'alice@example.com';
type Cart = {
  email: string;
  items: { productId: string; quantity: number }[];
  couponCode?: string;
};
const CABLE: Cart = { email: ALICE, items: [{ productId: 'prod_cable', quantity: 1 }] };

async function placeOrder(cart: Cart = CABLE, a = app): Promise<OrderView> {
  const q = (await a.inject({ method: 'POST', url: '/quotes', payload: cart })).json<QuoteView>();
  const res = await a.inject({
    method: 'POST',
    url: '/orders',
    payload: { ...cart, expectedTotalMinor: q.totalMinor },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(res.statusCode).toBe(201);
  return res.json<OrderView>();
}

const pay = (id: string, outcome: 'succeeded' | 'declined' = 'succeeded', key = randomUUID()) =>
  app.inject({
    method: 'POST',
    url: `/orders/${id}/payment-attempts`,
    payload: { outcome },
    headers: { 'idempotency-key': key },
  });
const cancel = (id: string) => app.inject({ method: 'POST', url: `/orders/${id}/cancel` });
const getOrder = async (id: string) =>
  (await app.inject({ method: 'GET', url: `/orders/${id}` })).json<OrderView>();

/** Moves an order's deadline relative to the database clock. */
const setDeadline = (id: string, offsetMs: number) =>
  db
    .updateTable('orders')
    .set({ expires_at: sql<Date>`clock_timestamp() + make_interval(secs => ${offsetMs / 1000})` })
    .where('id', '=', id)
    .execute();

/** Locks an order row from another transaction, as an in-flight payment would. Returns the release. */
async function holdOrderLock(orderId: string): Promise<() => Promise<void>> {
  let release!: () => void;
  let locked!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const isLocked = new Promise<void>((r) => (locked = r));
  const done = db.transaction().execute(async (trx) => {
    await trx.selectFrom('orders').select('id').where('id', '=', orderId).forUpdate().execute();
    locked();
    await released;
  });
  await isLocked;
  return async () => {
    release();
    await done;
  };
}

const stockOf = async (id: string) =>
  (
    await db
      .selectFrom('products')
      .select('in_stock')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  ).in_stock;
const countersOf = (id = 'cus_alice') =>
  db
    .selectFrom('customers')
    .select(['completed_orders_count as completed', 'abandoned_orders_count as abandoned'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
const rowsFor = async (table: 'payment_attempts' | 'outbox', orderId: string) =>
  db.selectFrom(table).selectAll().where('order_id', '=', orderId).execute();
const storedStatus = (id: string) =>
  db
    .selectFrom('orders')
    .select(['order_status', 'payment_status'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

describe('payments', () => {
  it('a successful payment confirms the order, counts it and queues one confirmation email', async () => {
    const o = await placeOrder();
    const res = await pay(o.id);

    expect(res.statusCode).toBe(201);
    expect(res.json().attempt.outcome).toBe('succeeded');
    const order = res.json().order as OrderView;
    expect(order).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'paid',
      availableActions: ['request_refund'],
    });
    expect(order.paidAt).not.toBeNull();
    expect(order.confirmationEmail).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await countersOf()).toEqual({ completed: 4, abandoned: 1 });
    expect(await stockOf('prod_cable')).toBe(199); // stays reserved
    expect(await rowsFor('outbox', o.id)).toHaveLength(1);
  });

  it('a declined payment changes nothing and can be retried until it succeeds', async () => {
    const o = await placeOrder();
    const declined = await pay(o.id, 'declined');
    expect(declined.statusCode).toBe(201);
    expect(declined.json().attempt).toMatchObject({ outcome: 'declined', reason: 'CARD_DECLINED' });
    expect(declined.json().order).toMatchObject({
      paymentStatus: 'pending',
      availableActions: ['pay', 'cancel'],
    });

    expect((await pay(o.id)).json().order.paymentStatus).toBe('paid');
    expect((await getOrder(o.id)).paymentAttempts.map((a) => a.outcome)).toEqual([
      'declined',
      'succeeded',
    ]);
  });

  it('retrying with the same Idempotency-Key returns the same attempt, sequentially and concurrently', async () => {
    const o = await placeOrder();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(o.id, 'succeeded', key)));
    results.push(await pay(o.id, 'succeeded', key));

    expect(results.map((r) => r.statusCode)).toEqual(Array(6).fill(201));
    expect(new Set(results.map((r) => r.json().attempt.attemptId)).size).toBe(1);
    expect(await rowsFor('payment_attempts', o.id)).toHaveLength(1);
    expect((await countersOf()).completed).toBe(4);
  });

  it('the same key with a different outcome is refused', async () => {
    const o = await placeOrder();
    const key = randomUUID();
    await pay(o.id, 'declined', key);
    const res = await pay(o.id, 'succeeded', key);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('concurrent payments with different keys: exactly one succeeds, one email, counted once', async () => {
    const o = await placeOrder();
    const results = await Promise.all(Array.from({ length: 5 }, () => pay(o.id)));

    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(
      results
        .filter((r) => r.statusCode === 409)
        .every((r) => r.json().error.code === 'ORDER_ALREADY_PAID'),
    ).toBe(true);
    const attempts = await rowsFor('payment_attempts', o.id);
    expect(attempts.filter((a) => a.outcome === 'succeeded')).toHaveLength(1);
    expect(await rowsFor('outbox', o.id)).toHaveLength(1);
    expect((await countersOf()).completed).toBe(4);
  });

  it('paying after the deadline is refused and expires the order on the spot', async () => {
    const o = await placeOrder({ ...CABLE, couponCode: 'WELCOME10' });
    await setDeadline(o.id, -1000);

    const res = await pay(o.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ORDER_EXPIRED');

    expect(await storedStatus(o.id)).toEqual({
      order_status: 'cancelled',
      payment_status: 'expired',
    });
    expect(await stockOf('prod_cable')).toBe(200);
    expect(await countersOf()).toEqual({ completed: 3, abandoned: 2 });
    expect((await rowsFor('payment_attempts', o.id)).map((a) => a.outcome)).toEqual(['rejected']);
    expect(await rowsFor('outbox', o.id)).toHaveLength(0);
    // The coupon is free again.
    expect((await placeOrder({ ...CABLE, couponCode: 'WELCOME10' })).coupon?.code).toBe(
      'WELCOME10',
    );
  });
});

describe('expiry', () => {
  it('shows an overdue order as expired, with no actions, before the worker has processed it', async () => {
    const o = await placeOrder();
    await setDeadline(o.id, -1000);

    expect(await getOrder(o.id)).toMatchObject({
      orderStatus: 'cancelled',
      paymentStatus: 'expired',
      availableActions: [],
    });
    expect(await storedStatus(o.id)).toEqual({
      order_status: 'awaiting_payment',
      payment_status: 'pending',
    });
  });

  it('a coupon held by an overdue order is listed as available again before the sweep runs', async () => {
    const o = await placeOrder({ ...CABLE, couponCode: 'WELCOME10' });
    const codes = async () =>
      (await app.inject({ method: 'GET', url: `/customers/me?email=${ALICE}` }))
        .json()
        .availableCoupons.map((c: { code: string }) => c.code);
    expect(await codes()).not.toContain('WELCOME10');
    await setDeadline(o.id, -1000);
    expect(await codes()).toContain('WELCOME10');
  });

  it('the worker job expires overdue orders only, releases stock, counts them once', async () => {
    const due = await placeOrder();
    const notDue = await placeOrder();
    await setDeadline(due.id, -1000);

    const job = expireOrdersJob(db, { EXPIRY_SWEEP_MS: 1000 }, silent);
    await job.run();
    await job.run(); // a second pass changes nothing

    expect(await storedStatus(due.id)).toEqual({
      order_status: 'cancelled',
      payment_status: 'expired',
    });
    expect(await storedStatus(notDue.id)).toEqual({
      order_status: 'awaiting_payment',
      payment_status: 'pending',
    });
    expect(await stockOf('prod_cable')).toBe(199);
    expect(await countersOf()).toEqual({ completed: 3, abandoned: 2 });
  });

  it('survives a restart: a deadline that passed while no worker ran is handled by a fresh worker', async () => {
    const o = await placeOrder();
    await setDeadline(o.id, -60_000); // expired a minute ago, with no worker running

    // A new process: its own connection pool and job instance, no in-memory state from before.
    const freshDb = createTestDatabase(2);
    await expireOrdersJob(freshDb, { EXPIRY_SWEEP_MS: 1000 }, silent).run();
    await freshDb.destroy();

    expect((await storedStatus(o.id)).payment_status).toBe('expired');
  });

  it('several workers sweeping at once expire each order exactly once', async () => {
    const orders = [];
    for (let i = 0; i < 20; i++) orders.push(await placeOrder());
    await db
      .updateTable('orders')
      .set({ expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
      .execute();
    expect(await stockOf('prod_cable')).toBe(180);

    // Small batches so the four workers interleave.
    const counts = await Promise.all(
      Array.from({ length: 4 }, () => expireOverdueOrders(db, { batchSize: 3 })),
    );

    expect(counts.reduce((a, b) => a + b, 0)).toBe(20);
    expect(await stockOf('prod_cable')).toBe(200);
    expect(await countersOf()).toEqual({ completed: 3, abandoned: 21 });
  });

  it('payment racing expiry at the deadline: every order ends in exactly one consistent state', async () => {
    const N = 40;
    const orders: OrderView[] = [];
    for (let i = 0; i < N; i++) orders.push(await placeOrder());
    const before = await countersOf();

    await Promise.all(
      orders.map(async (o, i) => {
        // Most deadlines land within ±15 ms of the race; a few are clearly past or clearly ahead,
        // so both outcomes are guaranteed to occur.
        const offsets = [-1000, -15, -10, -5, 0, 5, 10, 15, 5000];
        await setDeadline(o.id, offsets[i % offsets.length]!);
        await Promise.all([pay(o.id), expireOverdueOrders(db)]);
      }),
    );

    let paid = 0;
    let expired = 0;
    for (const o of orders) {
      const status = await storedStatus(o.id);
      const succeeded = (await rowsFor('payment_attempts', o.id)).filter(
        (a) => a.outcome === 'succeeded',
      );
      const emails = await rowsFor('outbox', o.id);
      if (status.payment_status === 'paid') {
        paid++;
        expect(status.order_status).toBe('confirmed');
        expect(succeeded).toHaveLength(1);
        expect(emails).toHaveLength(1);
      } else {
        expired++;
        expect(status).toEqual({ order_status: 'cancelled', payment_status: 'expired' });
        expect(succeeded).toHaveLength(0);
        expect(emails).toHaveLength(0);
      }
    }

    expect(paid + expired).toBe(N);
    expect(paid).toBeGreaterThan(0);
    expect(expired).toBeGreaterThan(0);
    const after = await countersOf();
    expect(after.completed - before.completed).toBe(paid);
    expect(after.abandoned - before.abandoned).toBe(expired);
    expect(await stockOf('prod_cable')).toBe(200 - paid);
  });

  it('a payment that waited on a lock past the deadline is judged at decision time, not start time', async () => {
    // Deterministic version of the race: another transaction holds the order while the deadline
    // passes. Postgres now() would still report the payment transaction's start, before the
    // deadline, and accept it; clock_timestamp() correctly refuses it.
    const o = await placeOrder();
    await setDeadline(o.id, 300);
    const release = await holdOrderLock(o.id);

    const payment = pay(o.id); // begins before the deadline, then blocks on the lock
    await new Promise((r) => setTimeout(r, 500));
    await release();

    const res = await payment;
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ORDER_EXPIRED');
    expect((await storedStatus(o.id)).payment_status).toBe('expired');
  });

  it('the sweep skips an order locked by a payment in progress instead of waiting for it', async () => {
    const o = await placeOrder();
    await setDeadline(o.id, -1000);
    const release = await holdOrderLock(o.id);

    expect(await expireOverdueOrders(db)).toBe(0); // returns at once: no blocking, no double handling
    await release();
    expect(await expireOverdueOrders(db)).toBe(1); // picked up on the next pass
  });

  it('the expiry window is configurable', async () => {
    const quick = buildApp({ db, config: { ORDER_TTL_SECONDS: 2 } });
    const o = await placeOrder(CABLE, quick);
    expect(Date.parse(o.expiresAt) - Date.parse(o.createdAt)).toBe(2000);
    await quick.close();
  });
});

describe('cancel', () => {
  it('cancels an unpaid order, releasing stock and coupon; repeating it is a no-op', async () => {
    const o = await placeOrder({ ...CABLE, couponCode: 'WELCOME10' });
    const res = await cancel(o.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      orderStatus: 'cancelled',
      paymentStatus: 'cancelled',
      availableActions: [],
    });
    expect(await stockOf('prod_cable')).toBe(200);
    expect(await countersOf()).toEqual({ completed: 3, abandoned: 2 });

    expect((await cancel(o.id)).statusCode).toBe(200);
    expect(await countersOf()).toEqual({ completed: 3, abandoned: 2 });

    const payAfter = await pay(o.id);
    expect(payAfter.statusCode).toBe(409);
    expect(payAfter.json().error.code).toBe('ORDER_CANCELLED');
    expect((await placeOrder({ ...CABLE, couponCode: 'WELCOME10' })).coupon?.code).toBe(
      'WELCOME10',
    );
  });

  it('refuses to cancel a paid order, and reports an overdue one as expired', async () => {
    const paid = await placeOrder();
    await pay(paid.id);
    expect((await cancel(paid.id)).json().error.code).toBe('ORDER_NOT_CANCELLABLE');

    const overdue = await placeOrder();
    await setDeadline(overdue.id, -1000);
    expect((await cancel(overdue.id)).json().error.code).toBe('ORDER_EXPIRED');
    expect((await storedStatus(overdue.id)).payment_status).toBe('expired');
  });
});

describe('GET /orders', () => {
  it('lists the customer’s orders newest first, 20 per page, without gaps or repeats', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 23; i++) ids.push((await placeOrder()).id);
    await placeOrder({ ...CABLE, email: 'brian.oneill@example.ie' });

    const page1 = (
      await app.inject({ method: 'GET', url: `/orders?email=${ALICE}` })
    ).json<OrderListView>();
    expect(page1.items).toHaveLength(20);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = (
      await app.inject({ method: 'GET', url: `/orders?email=${ALICE}&cursor=${page1.nextCursor}` })
    ).json<OrderListView>();
    expect(page2.nextCursor).toBeNull();

    expect([...page1.items, ...page2.items].map((o) => o.id)).toEqual([...ids].reverse());
    expect(page1.items[0]).toMatchObject({
      itemCount: 1,
      currency: 'GBP',
      paymentStatus: 'pending',
    });
  });

  it('shows overdue orders as expired in the list too', async () => {
    const o = await placeOrder();
    await setDeadline(o.id, -1000);
    const list = (
      await app.inject({ method: 'GET', url: `/orders?email=${ALICE}` })
    ).json<OrderListView>();
    expect(list.items[0]).toMatchObject({
      id: o.id,
      paymentStatus: 'expired',
      orderStatus: 'cancelled',
    });
  });
});
