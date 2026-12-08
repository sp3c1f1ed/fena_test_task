import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api';
import { ErrorMessage, OrderStatusBadge, PaymentStatusBadge } from '../components/ui';
import { formatDateTime, formatMoney } from '../format';
import { useSession } from '../session';

export function OrdersPage() {
  const { email } = useSession();
  const orders = useInfiniteQuery({
    queryKey: ['orders', email],
    queryFn: ({ pageParam }) => api.orders(email!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = orders.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section>
      <h1>My orders</h1>
      <ErrorMessage error={orders.error} />
      {orders.isPending && <p className="muted">Loading…</p>}
      {!orders.isPending && items.length === 0 && (
        <p>
          No orders yet. <Link to="/shop">Start shopping</Link>.
        </p>
      )}
      <ul className="order-list">
        {items.map((o) => (
          <li key={o.id}>
            <Link to={`/orders/${o.id}`} className="card order-row">
              <span className="mono">{o.id.slice(0, 8)}</span>
              <span className="muted">{formatDateTime(o.createdAt)}</span>
              <span>
                {o.itemCount} item{o.itemCount === 1 ? '' : 's'}
              </span>
              <span className="badges">
                <OrderStatusBadge status={o.orderStatus} />
                <PaymentStatusBadge status={o.paymentStatus} />
              </span>
              <strong className="num">{formatMoney(o.totalMinor, o.currency)}</strong>
            </Link>
          </li>
        ))}
      </ul>
      {orders.hasNextPage && (
        <button onClick={() => void orders.fetchNextPage()} disabled={orders.isFetchingNextPage}>
          {orders.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
