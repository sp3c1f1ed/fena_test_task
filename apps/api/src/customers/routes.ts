import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Email, type CustomerView } from '@fena/shared';
import type { AppDeps } from '../app';
import { expireOverdueOrders } from '../orders/transitions';
import { findCustomerByEmail, listAvailableCoupons } from './repository';

/**
 * Without authentication the email is the customer's only identifier. This endpoint lets the UI
 * show the right currency, VAT and coupons; with auth it becomes `/me` for the signed-in user.
 */
export function customerRoutes(app: FastifyInstance, { db }: AppDeps) {
  app.get('/customers/me', async (req): Promise<CustomerView> => {
    const { email } = z.object({ email: Email }).parse(req.query);
    const c = await findCustomerByEmail(db, email);
    // Coupons held by this customer's overdue orders are free again, as in quote and create.
    await expireOverdueOrders(db, { customerId: c.id });
    const coupons = await listAvailableCoupons(db, c.id);
    return {
      name: c.name,
      email: c.email,
      deliveryCountry: c.delivery_country,
      orderCurrency: c.order_currency,
      completedOrdersCount: c.completed_orders_count,
      abandonedOrdersCount: c.abandoned_orders_count,
      availableCoupons: coupons.map(({ code, discountBps, category }) => ({
        code,
        discountBps,
        category,
      })),
    };
  });
}
