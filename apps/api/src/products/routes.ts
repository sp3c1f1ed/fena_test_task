import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Currency, type ProductView } from '@fena/shared';
import type { AppDeps } from '../app';
import { listProducts, toProductView } from './repository';

export function productRoutes(app: FastifyInstance, { db }: AppDeps) {
  app.get('/products', async (req): Promise<ProductView[]> => {
    const { currency } = z.object({ currency: Currency }).parse(req.query);
    return (await listProducts(db)).map((p) => toProductView(p, currency));
  });
}
