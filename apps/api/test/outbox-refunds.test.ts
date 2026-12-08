import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrderView, QuoteView } from '@fena/shared';
import { buildApp } from '../src/app';
import { seed } from '../src/db/seed';
import {
  SimulatedEmailProvider,
  SimulatedRefundProvider,
  TransientError,
  type EmailMessage,
  type EmailProvider,
  type Providers,
  type RefundProvider,
} from '../src/outbox/providers';
import {
  claimDue,
  markDone,
  relayOnce,
  retryDelayMs,
  type RelaySettings,
} from '../src/outbox/relay';
import { createTestDatabase, truncateAll } from './helpers';

const db = createTestDatabase(30);
const app = buildApp({ db, config: { ORDER_TTL_SECONDS: 600 } });
afterAll(async () => {
  await app.close();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await seed(db);
});

const SETTINGS: RelaySettings = { leaseMs: 30_000, retryBaseMs: 2_000, emailMaxAttempts: 3 };
const ALICE = 'alice@example.com';

// ---- providers for tests -------------------------------------------------------------------

const inbox = () => new SimulatedEmailProvider(db, 0); // always delivers
const neverRefundFails = new SimulatedRefundProvider(0);
const providers = (
  email: EmailProvider = inbox(),
  refund: RefundProvider = neverRefundFails,
): Providers => ({
  email,
  refund,
});

/** Fails the first `n` sends, then delivers. Counts every call. */
function flaky(n: number) {
  const real = inbox();
  const p = {
    calls: 0,
    async send(m: EmailMessage) {
      p.calls++;
      if (p.calls <= n) throw new TransientError(`simulated outage #${p.calls}`);
      await real.send(m);
    },
  };
  return p;
}

const alwaysFails: EmailProvider = {
  async send() {
    throw new TransientError('provider down');
  },
};

// ---- helpers -------------------------------------------------------------------------------

interface Cart {
  email: string;
  items: { productId: string; quantity: number }[];
  couponCode?: string;
}

async function placePaidOrder(
  cart: Cart = { email: ALICE, items: [{ productId: 'prod_desk', quantity: 1 }] },
) {
  const q = (await app.inject({ method: 'POST', url: '/quotes', payload: cart })).json<QuoteView>();
  const created = await app.inject({
    method: 'POST',
    url: '/orders',
    payload: { ...cart, expectedTotalMinor: q.totalMinor },
    headers: { 'idempotency-key': randomUUID() },
  });
  const id = created.json<OrderView>().id;
  const paid = await app.inject({
    method: 'POST',
    url: `/orders/${id}/payment-attempts`,
    payload: { outcome: 'succeeded' },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(paid.statusCode).toBe(201);
  return id;
}

const getOrder = async (id: string) =>
  (await app.inject({ method: 'GET', url: `/orders/${id}` })).json<OrderView>();
const refund = (id: string, key = randomUUID()) =>
  app.inject({ method: 'POST', url: `/orders/${id}/refund`, headers: { 'idempotency-key': key } });

/** Makes every pending outbox row due now, instead of waiting out the backoff. */
const makeDue = () =>
  db
    .updateTable('outbox')
    .set({ next_attempt_at: sql<Date>`clock_timestamp()` })
    .where('status', '=', 'pending')
    .execute();

const sentEmails = () => db.selectFrom('sent_emails').selectAll().execute();
const outboxRow = (orderId: string, kind = 'order_confirmation') =>
  db
    .selectFrom('outbox')
    .selectAll()
    .where('order_id', '=', orderId)
    .where('kind', '=', kind as 'refund')
    .executeTakeFirstOrThrow();

// ---- confirmation email --------------------------------------------------------------------

describe('confirmation email', () => {
  it('is delivered with the order details after payment, without touching order status', async () => {
    const id = await placePaidOrder();
    expect((await getOrder(id)).confirmationEmail?.status).toBe('pending'); // payment did not wait for it

    await relayOnce(db, providers(), SETTINGS);

    const o = await getOrder(id);
    expect(o).toMatchObject({ orderStatus: 'confirmed', paymentStatus: 'paid' });
    expect(o.confirmationEmail).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    const body = o.confirmationEmail!.content!.body;
    expect(o.confirmationEmail!.content!.to).toBe(ALICE);
    expect(body).toContain(id);
    expect(body).toContain('1 × Oak Writing Desk');
    expect(body).toContain('VAT 20% (GB)');
    expect(body).toContain('Total paid:  £299.99');
    expect(await sentEmails()).toHaveLength(1);
  });

  it('a temporary failure is retried with growing delays and eventually delivered', async () => {
    const id = await placePaidOrder();
    const provider = flaky(2);

    await relayOnce(db, providers(provider), SETTINGS);
    let row = await outboxRow(id);
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error: 'simulated outage #1',
    });
    const firstDelay = row.next_attempt_at.getTime() - Date.now();
    expect(firstDelay).toBeGreaterThan(1_000); // ≈ 2 s

    // Not due yet: nothing happens.
    expect(await relayOnce(db, providers(provider), SETTINGS)).toBe(0);

    await makeDue();
    await relayOnce(db, providers(provider), SETTINGS);
    row = await outboxRow(id);
    expect(row.attempts).toBe(2);
    expect(row.next_attempt_at.getTime() - Date.now()).toBeGreaterThan(3_000); // ≈ 4 s

    await makeDue();
    await relayOnce(db, providers(provider), SETTINGS);
    expect((await getOrder(id)).confirmationEmail).toMatchObject({ status: 'sent', attempts: 3 });
    expect(await sentEmails()).toHaveLength(1);
  });

  it('a permanently failing email is marked failed, never changes the order, and can be resent', async () => {
    const id = await placePaidOrder();
    for (let i = 0; i < SETTINGS.emailMaxAttempts; i++) {
      await makeDue();
      await relayOnce(db, providers(alwaysFails), SETTINGS);
    }

    let o = await getOrder(id);
    expect(o).toMatchObject({ orderStatus: 'confirmed', paymentStatus: 'paid' });
    expect(o.confirmationEmail).toMatchObject({
      status: 'failed',
      attempts: 3,
      lastError: 'provider down',
    });
    expect(o.availableActions).toEqual(['request_refund', 'resend_confirmation']);

    // Further passes do not pick up a failed email.
    await makeDue();
    expect(await relayOnce(db, providers(alwaysFails), SETTINGS)).toBe(0);

    const resent = await app.inject({
      method: 'POST',
      url: `/orders/${id}/confirmation-email/resend`,
    });
    expect(resent.statusCode).toBe(200);
    expect(resent.json().confirmationEmail).toMatchObject({ status: 'pending', attempts: 0 });
    await relayOnce(db, providers(), SETTINGS);

    o = await getOrder(id);
    expect(o.confirmationEmail?.status).toBe('sent');
    expect(o.availableActions).toEqual(['request_refund']);
    expect(
      (await app.inject({ method: 'POST', url: `/orders/${id}/confirmation-email/resend` }))
        .statusCode,
    ).toBe(409);
  });

  it('several relays running at once send each email exactly once', async () => {
    const ids = [];
    for (let i = 0; i < 10; i++)
      ids.push(
        await placePaidOrder({ email: ALICE, items: [{ productId: 'prod_cable', quantity: 1 }] }),
      );

    let calls = 0;
    const real = inbox();
    const slow: EmailProvider = {
      async send(m) {
        calls++;
        await new Promise((r) => setTimeout(r, 20));
        await real.send(m);
      },
    };
    await Promise.all(
      Array.from({ length: 3 }, () =>
        relayOnce(db, providers(slow), { ...SETTINGS, batchSize: 4 }),
      ),
    );
    await Promise.all(
      Array.from({ length: 3 }, () =>
        relayOnce(db, providers(slow), { ...SETTINGS, batchSize: 4 }),
      ),
    );

    expect(calls).toBe(10);
    expect(await sentEmails()).toHaveLength(10);
    for (const id of ids) expect((await outboxRow(id)).status).toBe('done');
  });

  it('a worker that crashed mid-send loses its lease; the takeover resends with the same key, no duplicate', async () => {
    const id = await placePaidOrder();

    // Worker A claims the row, delivers, then "crashes" before recording the result.
    const [claimed] = await claimDue(db, 10, SETTINGS.leaseMs);
    expect(claimed).toBeDefined();
    await inbox().send({ idempotencyKey: claimed!.id, to: ALICE, subject: 's', body: 'b' });

    // While A's lease is valid nobody else takes the row.
    expect(await relayOnce(db, providers(), SETTINGS)).toBe(0);

    // Lease runs out; worker B takes over and sends again with the same idempotency key.
    await db
      .updateTable('outbox')
      .set({ locked_until: sql<Date>`clock_timestamp() - interval '1 second'` })
      .execute();
    expect(await relayOnce(db, providers(), SETTINGS)).toBe(1);

    expect(await sentEmails()).toHaveLength(1); // provider deduplicated
    expect((await outboxRow(id)).status).toBe('done');
    // A wakes up and tries to record its result with its stale lease: ignored.
    expect(await markDone(db, claimed!)).toBe(false);
  });

  it('exactly one confirmation per order, even when payment is submitted repeatedly', async () => {
    const id = await placePaidOrder();
    await app.inject({
      method: 'POST',
      url: `/orders/${id}/payment-attempts`,
      payload: { outcome: 'succeeded' },
      headers: { 'idempotency-key': randomUUID() },
    });
    await relayOnce(db, providers(), SETTINGS);
    await relayOnce(db, providers(), SETTINGS);
    expect(
      await db.selectFrom('outbox').selectAll().where('order_id', '=', id).execute(),
    ).toHaveLength(1);
    expect(await sentEmails()).toHaveLength(1);
  });

  it('backoff doubles and is capped at five minutes', () => {
    expect([1, 2, 3, 4].map((a) => retryDelayMs(a, 2_000))).toEqual([2_000, 4_000, 8_000, 16_000]);
    expect(retryDelayMs(20, 2_000)).toBe(300_000);
  });
});

// ---- refunds -------------------------------------------------------------------------------

describe('refunds', () => {
  it('a paid order is refunded asynchronously: no restock, coupon not returned, counters unchanged', async () => {
    const id = await placePaidOrder({
      email: ALICE,
      items: [{ productId: 'prod_desk', quantity: 1 }],
      couponCode: 'WELCOME10',
    });
    const stockBefore = (
      await db
        .selectFrom('products')
        .select('in_stock')
        .where('id', '=', 'prod_desk')
        .executeTakeFirstOrThrow()
    ).in_stock;

    const res = await refund(id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      orderStatus: 'confirmed',
      paymentStatus: 'refund_pending',
      availableActions: [],
      refund: { status: 'pending' },
    });

    await relayOnce(db, providers(), SETTINGS);

    const o = await getOrder(id);
    expect(o).toMatchObject({
      orderStatus: 'refunded',
      paymentStatus: 'refunded',
      refund: { status: 'done' },
    });
    expect(o.refundedAt).not.toBeNull();
    const stockAfter = (
      await db
        .selectFrom('products')
        .select('in_stock')
        .where('id', '=', 'prod_desk')
        .executeTakeFirstOrThrow()
    ).in_stock;
    expect(stockAfter).toBe(stockBefore);
    const alice = await db
      .selectFrom('customers')
      .selectAll()
      .where('id', '=', 'cus_alice')
      .executeTakeFirstOrThrow();
    expect(alice).toMatchObject({ completed_orders_count: 4, abandoned_orders_count: 1 });
    const me = (await app.inject({ method: 'GET', url: `/customers/me?email=${ALICE}` })).json();
    expect(me.availableCoupons.map((c: { code: string }) => c.code)).not.toContain('WELCOME10');
  });

  it('a temporarily failing refund stays pending and is retried until it succeeds', async () => {
    const id = await placePaidOrder();
    await refund(id);
    let refundCalls = 0;
    const flakyRefund = {
      async refund() {
        refundCalls++;
        if (refundCalls <= 4) throw new TransientError('refund provider 503');
      },
    };
    // More failures than the email limit: refunds are never given up on.
    for (let i = 0; i < 5; i++) {
      await makeDue();
      await relayOnce(db, providers(inbox(), flakyRefund), SETTINGS);
    }
    expect(refundCalls).toBe(5);
    expect(await getOrder(id)).toMatchObject({
      paymentStatus: 'refunded',
      refund: { status: 'done', attempts: 5 },
    });
  });

  it('the same key is a no-op; a second refund with another key is refused; double clicks make one refund', async () => {
    const id = await placePaidOrder();
    const key = randomUUID();
    const [a, b] = await Promise.all([refund(id, key), refund(id, key)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);

    const other = await refund(id);
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('REFUND_ALREADY_REQUESTED');

    const id2 = await placePaidOrder();
    const results = await Promise.all([refund(id2), refund(id2), refund(id2)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);

    const refundRows = await db
      .selectFrom('outbox')
      .selectAll()
      .where('kind', '=', 'refund')
      .execute();
    expect(refundRows).toHaveLength(2);
  });

  it('only paid orders can be refunded, and the request needs an Idempotency-Key', async () => {
    const cart = { email: ALICE, items: [{ productId: 'prod_desk', quantity: 1 }] };
    const q = (
      await app.inject({ method: 'POST', url: '/quotes', payload: cart })
    ).json<QuoteView>();
    const unpaid = (
      await app.inject({
        method: 'POST',
        url: '/orders',
        payload: { ...cart, expectedTotalMinor: q.totalMinor },
        headers: { 'idempotency-key': randomUUID() },
      })
    ).json<OrderView>();

    const res = await refund(unpaid.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ORDER_NOT_REFUNDABLE');
    expect(
      (await app.inject({ method: 'POST', url: `/orders/${unpaid.id}/refund` })).statusCode,
    ).toBe(400);
  });

  it('a failing confirmation email does not hold up the refund', async () => {
    const id = await placePaidOrder();
    await refund(id);
    await relayOnce(db, providers(alwaysFails), SETTINGS);
    const o = await getOrder(id);
    expect(o.paymentStatus).toBe('refunded');
    expect(o.confirmationEmail?.status).toBe('pending');
  });
});
