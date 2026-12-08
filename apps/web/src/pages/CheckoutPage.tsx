import { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import type { QuoteView } from '@fena/shared';
import { api, ApiError } from '../api';
import { ErrorMessage } from '../components/ui';
import { formatBps, formatMoney } from '../format';
import { useSession } from '../session';
import { Breakdown } from '../components/Breakdown';

/**
 * Every amount shown here comes from the server's quote (POST /quotes), recomputed whenever the
 * cart or coupon changes. The order is placed with the quoted total; if the server's price has
 * changed meanwhile it refuses (409 PRICE_CHANGED) and the new quote is shown.
 */
export function CheckoutPage() {
  const { email, cart, setQuantity, clearCart } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const customer = useQuery({ queryKey: ['customer', email], queryFn: () => api.customer(email!) });

  const [couponInput, setCouponInput] = useState('');
  const [couponCode, setCouponCode] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | null>(null);

  const items = useMemo(
    () => Object.entries(cart).map(([productId, quantity]) => ({ productId, quantity })),
    [cart],
  );
  const quoteRequest = { email: email!, items, ...(couponCode ? { couponCode } : {}) };
  const quote = useQuery({
    queryKey: ['quote', quoteRequest],
    queryFn: () => api.quote(quoteRequest),
    enabled: items.length > 0,
    placeholderData: keepPreviousData,
  });

  // One idempotency key per checkout attempt: a double click or a retried request after a
  // network error creates one order. A different cart or coupon is a new attempt.
  const fingerprint = JSON.stringify(quoteRequest);
  const [attempt, setAttempt] = useState(() => ({ fingerprint, key: crypto.randomUUID() }));
  if (attempt.fingerprint !== fingerprint) {
    setAttempt({ fingerprint, key: crypto.randomUUID() });
  }

  const placeOrder = useMutation({
    mutationFn: (q: QuoteView) =>
      api.createOrder({ ...quoteRequest, expectedTotalMinor: q.totalMinor }, attempt.key),
    onSuccess: (order) => {
      clearCart();
      void queryClient.invalidateQueries({ queryKey: ['customer'] });
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      navigate(`/orders/${order.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'PRICE_CHANGED') {
        const fresh = (err.details as { quote?: QuoteView } | undefined)?.quote;
        setNotice(
          fresh
            ? `The total changed to ${formatMoney(fresh.totalMinor, fresh.currency)}. Please review it and place the order again.`
            : 'The total changed. Please review it and place the order again.',
        );
        void queryClient.invalidateQueries({ queryKey: ['quote'] });
      }
    },
  });

  if (items.length === 0) {
    return (
      <section>
        <h1>Checkout</h1>
        <p>
          Your cart is empty. <Link to="/shop">Browse products</Link>.
        </p>
      </section>
    );
  }

  const q = quote.data;
  const coupons = customer.data?.availableCoupons ?? [];
  const quoteError = quote.error;
  const badProduct =
    quoteError instanceof ApiError
      ? (quoteError.details as { productId?: string } | undefined)?.productId
      : undefined;

  return (
    <section className="checkout">
      <div className="checkout-main">
        <h1>Checkout</h1>
        <div className="card">
          <h2>Items</h2>
          <ul className="cart-lines">
            {items.map(({ productId, quantity }) => {
              const line = q?.lines.find((l) => l.productId === productId);
              return (
                <li key={productId} className={badProduct === productId ? 'line-error' : ''}>
                  <span className="grow">{line?.name ?? productId}</span>
                  <div className="stepper">
                    <button
                      onClick={() => setQuantity(productId, quantity - 1)}
                      aria-label="Decrease"
                    >
                      −
                    </button>
                    <span>{quantity}</span>
                    <button
                      onClick={() => setQuantity(productId, quantity + 1)}
                      aria-label="Increase"
                    >
                      +
                    </button>
                  </div>
                  <button className="link" onClick={() => setQuantity(productId, 0)}>
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="card">
          <h2>Discount coupon</h2>
          {couponCode ? (
            <p>
              Applied: <strong>{couponCode.toUpperCase()}</strong>{' '}
              <button className="link" onClick={() => setCouponCode(undefined)}>
                Remove
              </button>
            </p>
          ) : (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (couponInput.trim()) setCouponCode(couponInput.trim());
              }}
            >
              <input
                list="coupons"
                value={couponInput}
                onChange={(e) => setCouponInput(e.target.value)}
                placeholder="Coupon code"
                aria-label="Coupon code"
              />
              <datalist id="coupons">
                {coupons.map((c) => (
                  <option key={c.code} value={c.code}>
                    {formatBps(c.discountBps)} off {c.category ?? 'everything'}
                  </option>
                ))}
              </datalist>
              <button>Apply</button>
            </form>
          )}
          {coupons.length > 0 && !couponCode && (
            <p className="hint">
              Your coupons:{' '}
              {coupons.map((c) => (
                <button key={c.code} className="chip" onClick={() => setCouponCode(c.code)}>
                  {c.code} · {formatBps(c.discountBps)} off {c.category ?? 'everything'}
                </button>
              ))}
            </p>
          )}
        </div>
      </div>

      <aside className="card summary">
        <h2>Order summary</h2>
        {quote.isPending && <p className="muted">Calculating…</p>}
        <ErrorMessage error={quoteError} />
        {q && !quoteError && <Breakdown order={q} />}
        {notice && <p className="notice">{notice}</p>}
        <ErrorMessage
          error={
            placeOrder.error instanceof ApiError && placeOrder.error.code === 'PRICE_CHANGED'
              ? null
              : placeOrder.error
          }
        />
        <button
          className="primary wide"
          disabled={!q || !!quoteError || quote.isFetching || placeOrder.isPending}
          onClick={() => {
            setNotice(null);
            if (q) placeOrder.mutate(q);
          }}
        >
          {placeOrder.isPending
            ? 'Placing order…'
            : q
              ? `Place order · ${formatMoney(q.totalMinor, q.currency)}`
              : 'Place order'}
        </button>
        <p className="hint">
          Once the order is placed, its items are reserved for you and you have a limited time to
          pay (shown on the order page).
        </p>
      </aside>
    </section>
  );
}
