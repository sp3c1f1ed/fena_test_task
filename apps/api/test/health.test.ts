import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createDatabase } from '../src/db/database';
import { createTestDatabase } from './helpers';

describe('GET /health', () => {
  const db = createTestDatabase(1);
  afterAll(() => db.destroy());

  it('returns 200 when the database is reachable', async () => {
    const app = buildApp({ db, config: { ORDER_TTL_SECONDS: 600 } });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('returns 503 when the database is unreachable, so a load balancer stops routing to it', async () => {
    const deadDb = createDatabase('postgres://fena:fena@127.0.0.1:1/nowhere', 1);
    const app = buildApp({ db: deadDb, config: { ORDER_TTL_SECONDS: 600 } });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    await deadDb.destroy();
  });
});
