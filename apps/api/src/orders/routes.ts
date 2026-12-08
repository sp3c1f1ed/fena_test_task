import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CreateOrderRequest,
  Email,
  PaymentAttemptRequest,
  QuoteRequest,
  type OrderListView,
  type QuoteView,
} from '@fena/shared';
import type { AppDeps } from '../app';
import { findCustomerByEmail } from '../customers/repository';
import { requireIdempotencyKey } from '../http/idempotency';
import { createOrder } from './create-order';
import { resendConfirmation } from '../outbox/resend';
import { attemptPayment } from './payments';
import { assertStockAvailable, prepareOrder } from './prepare';
import { requestRefund } from './refunds';
import { cancelOrder, expireOverdueOrders } from './transitions';
import { listOrders, loadOrderView } from './view';

type IdParams = { Params: { id: string } };

export function orderRoutes(app: FastifyInstance, { db, config }: AppDeps) {
  /** Prices a cart exactly as order creation would. Only side effect: expiring the customer's own overdue orders. */
  app.post('/quotes', async (req): Promise<QuoteView> => {
    const body = QuoteRequest.parse(req.body);
    const customer = await findCustomerByEmail(db, body.email);
    await expireOverdueOrders(db, { customerId: customer.id });
    const prepared = await prepareOrder(db, customer, body);
    assertStockAvailable(prepared);
    return prepared.priced;
  });

  app.post('/orders', async (req, reply) => {
    const key = requireIdempotencyKey(req);
    const body = CreateOrderRequest.parse(req.body);
    const { order, replayed } = await createOrder(db, config.ORDER_TTL_SECONDS, key, body);
    if (replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(201).send(order);
  });

  app.get('/orders', async (req): Promise<OrderListView> => {
    const { email, cursor } = z
      .object({ email: Email, cursor: z.string().optional() })
      .parse(req.query);
    const customer = await findCustomerByEmail(db, email);
    return listOrders(db, customer.id, cursor);
  });

  app.get<IdParams>('/orders/:id', async (req) => loadOrderView(db, req.params.id));

  app.post<IdParams>('/orders/:id/payment-attempts', async (req, reply) => {
    const key = requireIdempotencyKey(req);
    const body = PaymentAttemptRequest.parse(req.body);
    const attempt = await attemptPayment(db, req.params.id, key, body);
    const order = await loadOrderView(db, req.params.id);
    return reply.code(201).send({ attempt, order });
  });

  app.post<IdParams>('/orders/:id/cancel', async (req) => {
    await cancelOrder(db, req.params.id);
    return loadOrderView(db, req.params.id);
  });

  app.post<IdParams>('/orders/:id/refund', async (req) => {
    const key = requireIdempotencyKey(req);
    await requestRefund(db, req.params.id, key);
    return loadOrderView(db, req.params.id);
  });

  app.post<IdParams>('/orders/:id/confirmation-email/resend', async (req) => {
    await resendConfirmation(db, req.params.id);
    return loadOrderView(db, req.params.id);
  });
}
