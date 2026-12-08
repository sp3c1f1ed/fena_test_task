import type { OrderView } from '@fena/shared';
import type { EmailMessage } from './providers';

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(new Date(iso)) + ' UTC';

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);

/** Plain-text confirmation built only from the order snapshot. */
export function renderConfirmationEmail(order: OrderView, idempotencyKey: string): EmailMessage {
  const c = order.currency;
  const lines = order.lines.map(
    (l) =>
      `  ${l.quantity} × ${l.name} @ ${money(l.unitPriceMinor, c)}` +
      `${l.discountMinor ? ` (−${money(l.discountMinor, c)})` : ''} = ${money(l.netMinor - l.discountMinor, c)}`,
  );
  const body = [
    `Hello ${order.customer.name},`,
    '',
    `Thank you for your order. Payment received on ${when(order.paidAt ?? order.createdAt)}.`,
    '',
    `Order ${order.id}`,
    ...lines,
    '',
    `  Subtotal:  ${money(order.subtotalMinor, c)}`,
    ...(order.discountMinor
      ? [`  Discount:  −${money(order.discountMinor, c)} (coupon ${order.coupon?.code})`]
      : []),
    `  VAT ${order.vatRateBps / 100}% (${order.deliveryCountry}):  ${money(order.vatMinor, c)}`,
    `  Total paid:  ${money(order.totalMinor, c)}`,
  ].join('\n');

  return {
    idempotencyKey,
    to: order.customer.email,
    subject: `Order confirmed: ${order.id.slice(0, 8)}`,
    body,
  };
}
