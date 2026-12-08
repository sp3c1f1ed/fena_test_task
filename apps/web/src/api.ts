import type {
  CreateOrderRequest,
  CustomerView,
  OrderListView,
  OrderView,
  ProductView,
  QuoteRequest,
  QuoteView,
  Currency,
} from '@fena/shared';

/** An error response from the API, with its stable code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Fetch = typeof fetch;

export async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
  fetchImpl: Fetch = fetch,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetchImpl(`/api${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'Cannot reach the server. Check your connection and try again.',
    );
  }

  const text = await res.text();
  const body: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } })?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'HTTP_' + res.status,
      err?.message ?? `Request failed (${res.status}).`,
      err?.details,
    );
  }
  return body as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const q = (email: string) => encodeURIComponent(email);

export const api = {
  customer: (email: string) => request<CustomerView>(`/customers/me?email=${q(email)}`),
  products: (currency: Currency) => request<ProductView[]>(`/products?currency=${currency}`),
  quote: (body: QuoteRequest) => request<QuoteView>('/quotes', { method: 'POST', body }),
  createOrder: (body: CreateOrderRequest, idempotencyKey: string) =>
    request<OrderView>('/orders', { method: 'POST', body, idempotencyKey }),
  orders: (email: string, cursor?: string) =>
    request<OrderListView>(`/orders?email=${q(email)}${cursor ? `&cursor=${cursor}` : ''}`),
  order: (id: string) => request<OrderView>(`/orders/${id}`),
  pay: (id: string, outcome: 'succeeded' | 'declined') =>
    request<{ order: OrderView }>(`/orders/${id}/payment-attempts`, {
      method: 'POST',
      body: { outcome },
      idempotencyKey: crypto.randomUUID(),
    }),
  cancel: (id: string) => request<OrderView>(`/orders/${id}/cancel`, { method: 'POST' }),
  requestRefund: (id: string, idempotencyKey: string) =>
    request<OrderView>(`/orders/${id}/refund`, { method: 'POST', idempotencyKey }),
  resendConfirmation: (id: string) =>
    request<OrderView>(`/orders/${id}/confirmation-email/resend`, { method: 'POST' }),
};
