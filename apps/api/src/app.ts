import Fastify, { type FastifyServerOptions } from 'fastify';
import { sql } from 'kysely';
import type { Config } from './config';
import type { Database } from './db/database';
import { customerRoutes } from './customers/routes';
import { registerErrorHandler } from './http/errors';
import { pathOnly } from './logger';
import { orderRoutes } from './orders/routes';
import { productRoutes } from './products/routes';

export interface AppDeps {
  db: Database;
  config: Pick<Config, 'ORDER_TTL_SECONDS'>;
}

export function buildApp(deps: AppDeps, options: FastifyServerOptions = {}) {
  const app = Fastify(options);
  registerErrorHandler(app);
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({
      error: { code: 'ROUTE_NOT_FOUND', message: `No route ${req.method} ${pathOnly(req.url)}.` },
    }),
  );

  /** Liveness and readiness in one: the API is useless without its database. */
  app.get('/health', async (_req, reply) => {
    try {
      await sql`SELECT 1`.execute(deps.db);
      return { status: 'ok' };
    } catch (err) {
      app.log.warn({ err }, 'health check: database unreachable');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  customerRoutes(app, deps);
  productRoutes(app, deps);
  orderRoutes(app, deps);

  return app;
}
