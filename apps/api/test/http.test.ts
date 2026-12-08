import { Writable } from 'node:stream';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { seed } from '../src/db/seed';
import { loggerOptions } from '../src/logger';
import { createTestDatabase, truncateAll } from './helpers';

const db = createTestDatabase(2);
afterAll(() => db.destroy());
beforeEach(async () => {
  await truncateAll(db);
  await seed(db);
});

describe('HTTP conventions', () => {
  it('answers unknown routes in the standard error format', async () => {
    const app = buildApp({ db, config: { ORDER_TTL_SECONDS: 600 } });
    const res = await app.inject({ method: 'GET', url: '/nope?x=1' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: 'ROUTE_NOT_FOUND', message: 'No route GET /nope.' },
    });
  });

  it('does not write customer emails from query strings into request logs', async () => {
    let logged = '';
    const stream = new Writable({
      write(chunk, _enc, done) {
        logged += String(chunk);
        done();
      },
    });
    const config = { ...loadConfig(), LOG_PRETTY: false, LOG_LEVEL: 'info' as const };
    const app = buildApp({ db, config }, { logger: { ...loggerOptions(config, 'api'), stream } });

    const res = await app.inject({ method: 'GET', url: '/customers/me?email=alice%40example.com' });
    expect(res.statusCode).toBe(200);
    expect(logged).toContain('"url":"/customers/me"');
    expect(logged).not.toMatch(/alice/i);
    await app.close();
  });
});
