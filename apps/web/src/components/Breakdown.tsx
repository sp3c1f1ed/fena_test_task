import type { QuoteView } from '@fena/shared';
import { formatBps, formatMoney } from '../format';

/** Lines, discount, VAT and total exactly as computed by the server. */
export function Breakdown({ order }: { order: QuoteView }) {
  const c = order.currency;
  return (
    <div className="breakdown">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num">Discount</th>
            <th className="num">VAT</th>
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.productId}>
              <td data-label="Item">{l.name}</td>
              <td data-label="Qty" className="num">
                {l.quantity}
              </td>
              <td data-label="Price" className="num">
                {formatMoney(l.unitPriceMinor, c)}
              </td>
              <td data-label="Discount" className="num">
                {l.discountMinor ? `−${formatMoney(l.discountMinor, c)}` : '—'}
              </td>
              <td data-label="VAT" className="num">
                {formatMoney(l.vatMinor, c)}
              </td>
              <td data-label="Total" className="num">
                {formatMoney(l.totalMinor, c)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="totals">
        <dt>Subtotal (excl. VAT)</dt>
        <dd>{formatMoney(order.subtotalMinor, c)}</dd>
        {order.discountMinor > 0 && (
          <>
            <dt>
              Discount
              {order.coupon &&
                ` (${order.coupon.code}, ${formatBps(order.coupon.discountBps)}${order.coupon.category ? ` on ${order.coupon.category}` : ''})`}
            </dt>
            <dd>−{formatMoney(order.discountMinor, c)}</dd>
          </>
        )}
        <dt>
          VAT {formatBps(order.vatRateBps)} ({order.deliveryCountry})
        </dt>
        <dd>{formatMoney(order.vatMinor, c)}</dd>
        <dt className="total">Total</dt>
        <dd className="total">{formatMoney(order.totalMinor, c)}</dd>
      </dl>
    </div>
  );
}
