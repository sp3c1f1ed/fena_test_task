import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import type { OrderAction, OrderView } from '@fena/shared';
import { api } from '../api';
import { Breakdown } from '../components/Breakdown';
import { Badge, ErrorMessage, OrderStatusBadge, PaymentStatusBadge } from '../components/ui';
import { formatCountdown, formatDateTime } from '../format';

/** Poll while something is still in progress on the server (payment window, email, refund). */
function needsPolling(o: OrderView | undefined): boolean {
  if (!o) return false;
  return (
    o.paymentStatus === 'pending' ||
    o.paymentStatus === 'refund_pending' ||
    o.confirmationEmail?.status === 'pending'
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function OrderPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.order(id),
    refetchInterval: (q) => (needsPolling(q.state.data) ? 2000 : false),
  });
  const o = order.data;

  // Countdown on the server's clock: offset = server time − local time when the view arrived.
  const offset = o ? Date.parse(o.serverTime) - order.dataUpdatedAt : 0;
  const now = useNow(o?.paymentStatus === 'pending');
  const remainingMs = o ? Date.parse(o.expiresAt) - (now + offset) : 0;
  const expiredLocally = o?.paymentStatus === 'pending' && remainingMs <= 0;
  useEffect(() => {
    if (expiredLocally) void queryClient.invalidateQueries({ queryKey: ['order', id] });
  }, [expiredLocally, id, queryClient]);

  const refundKey = useRef(crypto.randomUUID());
  const action = useMutation({
    mutationFn: async (a: OrderAction | 'pay_declined') => {
      switch (a) {
        case 'pay':
          return (await api.pay(id, 'succeeded')).order;
        case 'pay_declined':
          return (await api.pay(id, 'declined')).order;
        case 'cancel':
          return api.cancel(id);
        case 'request_refund':
          return api.requestRefund(id, refundKey.current);
        case 'resend_confirmation':
          return api.resendConfirmation(id);
      }
    },
    onSuccess: (updated) => queryClient.setQueryData(['order', id], updated),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['order', id] });
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      void queryClient.invalidateQueries({ queryKey: ['customer'] });
    },
  });

  if (order.isPending) return <p className="muted">Loading…</p>;
  if (!o) return <ErrorMessage error={order.error} />;

  const can = (a: OrderAction) => o.availableActions.includes(a) && !expiredLocally;
  const busy = action.isPending;
  const lastAttempt = o.paymentAttempts.at(-1);

  return (
    <section className="order">
      <p>
        <Link to="/orders">← My orders</Link>
      </p>
      <div className="page-head">
        <h1>Order {o.id.slice(0, 8)}</h1>
        <div className="badges">
          <OrderStatusBadge status={o.orderStatus} />
          <PaymentStatusBadge status={o.paymentStatus} />
        </div>
      </div>
      <p className="muted">
        Placed {formatDateTime(o.createdAt)} by {o.customer.name} ({o.customer.email})
      </p>

      {o.paymentStatus === 'pending' && !expiredLocally && (
        <div className="card callout">
          <p>
            Pay within <strong className="countdown">{formatCountdown(remainingMs)}</strong> or the
            order expires and the items are released.
          </p>
          {lastAttempt?.outcome === 'declined' && (
            <p className="error">Your last payment was declined. You can try again.</p>
          )}
        </div>
      )}
      {o.paymentStatus === 'expired' && (
        <div className="card callout muted">
          This order expired because it was not paid in time.
        </div>
      )}

      <div className="actions">
        {can('pay') && (
          <>
            <button className="primary" disabled={busy} onClick={() => action.mutate('pay')}>
              Pay (simulate success)
            </button>
            <button disabled={busy} onClick={() => action.mutate('pay_declined')}>
              Pay (simulate decline)
            </button>
          </>
        )}
        {can('cancel') && (
          <button className="danger" disabled={busy} onClick={() => action.mutate('cancel')}>
            Cancel order
          </button>
        )}
        {can('request_refund') && (
          <button disabled={busy} onClick={() => action.mutate('request_refund')}>
            Request full refund
          </button>
        )}
        {can('resend_confirmation') && (
          <button disabled={busy} onClick={() => action.mutate('resend_confirmation')}>
            Resend confirmation email
          </button>
        )}
      </div>
      <ErrorMessage error={action.error} />

      <div className="order-grid">
        <div className="card">
          <h2>Details</h2>
          <Breakdown order={o} />
        </div>

        <div className="side">
          <div className="card">
            <h2>Payment attempts</h2>
            {o.paymentAttempts.length === 0 ? (
              <p className="muted">None yet.</p>
            ) : (
              <ul className="events">
                {o.paymentAttempts.map((a) => (
                  <li key={a.id}>
                    <Badge
                      value={
                        a.outcome === 'succeeded'
                          ? 'paid'
                          : a.outcome === 'declined'
                            ? 'failed'
                            : 'cancelled'
                      }
                      label={a.outcome}
                    />{' '}
                    {formatDateTime(a.createdAt)}
                    {a.reason && <span className="muted"> · {a.reason}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {o.refund && (
            <div className="card">
              <h2>Refund</h2>
              <p>
                <Badge
                  value={o.refund.status === 'done' ? 'refunded' : 'pending'}
                  label={o.refund.status === 'done' ? 'Refunded' : 'Processing'}
                />{' '}
                {o.refundedAt && formatDateTime(o.refundedAt)}
              </p>
              {o.refund.lastError && (
                <p className="muted">
                  Attempt {o.refund.attempts} failed: {o.refund.lastError}. Retrying automatically.
                </p>
              )}
            </div>
          )}

          {o.confirmationEmail && (
            <div className="card">
              <h2>Confirmation email</h2>
              <p>
                <Badge value={o.confirmationEmail.status} label={o.confirmationEmail.status} />{' '}
                {o.confirmationEmail.attempts > 0 && (
                  <span className="muted">
                    {o.confirmationEmail.attempts} attempt
                    {o.confirmationEmail.attempts > 1 ? 's' : ''}
                  </span>
                )}
              </p>
              {o.confirmationEmail.status === 'pending' && o.confirmationEmail.lastError && (
                <p className="muted">
                  Last attempt failed ({o.confirmationEmail.lastError}). Next try{' '}
                  {o.confirmationEmail.nextAttemptAt &&
                    formatDateTime(o.confirmationEmail.nextAttemptAt)}
                  .
                </p>
              )}
              {o.confirmationEmail.status === 'failed' && (
                <p className="error">
                  Could not be delivered after {o.confirmationEmail.attempts} attempts:{' '}
                  {o.confirmationEmail.lastError}
                </p>
              )}
              {o.confirmationEmail.content && (
                <details>
                  <summary>
                    View email to {o.confirmationEmail.content.to}: “
                    {o.confirmationEmail.content.subject}”
                  </summary>
                  <pre className="email">{o.confirmationEmail.content.body}</pre>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
