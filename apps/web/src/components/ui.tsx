import type { OrderStatus, PaymentStatus } from '@fena/shared';
import { ApiError } from '../api';
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from '../format';

const TONE: Record<string, string> = {
  awaiting_payment: 'warn',
  pending: 'warn',
  refund_pending: 'warn',
  confirmed: 'ok',
  paid: 'ok',
  sent: 'ok',
  cancelled: 'muted',
  expired: 'muted',
  refunded: 'info',
  failed: 'bad',
};

export function Badge({ value, label }: { value: string; label?: string }) {
  return <span className={`badge badge-${TONE[value] ?? 'muted'}`}>{label ?? value}</span>;
}

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <Badge value={status} label={`Order: ${ORDER_STATUS_LABEL[status]}`} />;
}

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  return <Badge value={status} label={`Payment: ${PAYMENT_STATUS_LABEL[status]}`} />;
}

export function ErrorMessage({ error }: { error: unknown }) {
  if (!error) return null;
  const message =
    error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
  return (
    <p className="error" role="alert">
      {message}
    </p>
  );
}
