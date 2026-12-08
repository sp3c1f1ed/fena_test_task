import { describe, expect, it } from 'vitest';
import { ApiError, request } from '../src/api';
import { formatBps, formatCountdown, formatMoney } from '../src/format';

describe('formatting', () => {
  it('formats minor units in the order currency', () => {
    expect(formatMoney(29999, 'GBP')).toBe('£299.99');
    expect(formatMoney(9078, 'EUR')).toBe('€90.78');
    expect(formatMoney(0, 'GBP')).toBe('£0.00');
  });

  it('formats basis points and countdowns', () => {
    expect(formatBps(1250)).toBe('12.5%');
    expect(formatBps(2300)).toBe('23%');
    expect(formatCountdown(600_000)).toBe('10:00');
    expect(formatCountdown(61_001)).toBe('1:02');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});

describe('api request', () => {
  const respond = (status: number, body: unknown) => async () =>
    new Response(body === undefined ? '' : JSON.stringify(body), { status });

  it('turns an error response into an ApiError with the server code', async () => {
    const fetchImpl = respond(409, {
      error: { code: 'PRICE_CHANGED', message: 'Changed', details: { quote: 1 } },
    });
    const err = await request('/orders', {}, fetchImpl as typeof fetch).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 409,
      code: 'PRICE_CHANGED',
      message: 'Changed',
      details: { quote: 1 },
    });
  });

  it('reports a network failure distinctly and tolerates non-JSON error bodies', async () => {
    const offline = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(request('/x', {}, offline as typeof fetch)).rejects.toMatchObject({
      code: 'NETWORK',
    });

    const html = async () => new Response('<html>Bad gateway</html>', { status: 502 });
    await expect(request('/x', {}, html as typeof fetch)).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });
  });

  it('sends the Idempotency-Key header and a JSON body', async () => {
    let seen: RequestInit | undefined;
    const capture = async (_url: string, init: RequestInit) => {
      seen = init;
      return new Response('{}', { status: 201 });
    };
    await request(
      '/orders',
      { method: 'POST', body: { a: 1 }, idempotencyKey: 'k-12345678' },
      capture as typeof fetch,
    );
    expect(seen?.headers).toMatchObject({
      'idempotency-key': 'k-12345678',
      'content-type': 'application/json',
    });
    expect(seen?.body).toBe('{"a":1}');
  });
});
