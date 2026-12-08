import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { MAX_QUANTITY_PER_LINE, type ProductView } from '@fena/shared';
import { api } from '../api';
import { ErrorMessage } from '../components/ui';
import { formatMoney } from '../format';
import { useSession } from '../session';

function availability(p: ProductView): { label: string; tone: string } {
  if (p.priceMinor === null) return { label: `Not sold in ${p.currency}`, tone: 'muted' };
  if (p.inStock > 0) {
    return p.inStock <= 3
      ? { label: `Only ${p.inStock} left`, tone: 'warn' }
      : { label: 'In stock', tone: 'ok' };
  }
  return p.allowSellingWhenOutOfStock
    ? { label: 'Backorder', tone: 'info' }
    : { label: 'Out of stock', tone: 'muted' };
}

/** Upper bound for the stepper; the server is the authority and re-checks at order time. */
function maxQuantity(p: ProductView): number {
  return p.allowSellingWhenOutOfStock
    ? MAX_QUANTITY_PER_LINE
    : Math.min(MAX_QUANTITY_PER_LINE, Math.max(0, p.inStock));
}

export function ShopPage() {
  const { email, cart, setQuantity } = useSession();
  const customer = useQuery({ queryKey: ['customer', email], queryFn: () => api.customer(email!) });
  const currency = customer.data?.orderCurrency;
  const products = useQuery({
    queryKey: ['products', currency],
    queryFn: () => api.products(currency!),
    enabled: !!currency,
  });
  const itemCount = Object.values(cart).reduce((a, b) => a + b, 0);

  return (
    <section>
      <div className="page-head">
        <h1>Products</h1>
        {itemCount > 0 && (
          <Link className="button primary" to="/checkout">
            Checkout ({itemCount})
          </Link>
        )}
      </div>
      <p className="muted">
        Prices exclude VAT, which is added at checkout for your delivery country.
      </p>
      <ErrorMessage error={customer.error ?? products.error} />
      {products.isPending && currency && <p className="muted">Loading…</p>}
      <ul className="grid">
        {products.data?.map((p) => {
          const qty = cart[p.id] ?? 0;
          const a = availability(p);
          const max = maxQuantity(p);
          return (
            <li key={p.id} className={`card product ${p.available ? '' : 'unavailable'}`}>
              <div className="product-top">
                <h2>{p.name}</h2>
                {p.category && <span className="tag">{p.category}</span>}
              </div>
              <p className="muted">{p.shortDescription}</p>
              <div className="product-bottom">
                <div>
                  <div className="price">
                    {p.priceMinor === null ? '—' : formatMoney(p.priceMinor, p.currency)}
                  </div>
                  <span className={`badge badge-${a.tone}`}>{a.label}</span>
                </div>
                {p.available &&
                  (qty === 0 ? (
                    <button onClick={() => setQuantity(p.id, 1)} disabled={max === 0}>
                      Add
                    </button>
                  ) : (
                    <div className="stepper" aria-label={`Quantity of ${p.name}`}>
                      <button onClick={() => setQuantity(p.id, qty - 1)} aria-label="Decrease">
                        −
                      </button>
                      <span>{qty}</span>
                      <button
                        onClick={() => setQuantity(p.id, qty + 1)}
                        disabled={qty >= max}
                        aria-label="Increase"
                      >
                        +
                      </button>
                    </div>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
