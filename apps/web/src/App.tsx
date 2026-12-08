import { useQuery } from '@tanstack/react-query';
import { Navigate, NavLink, Route, Routes } from 'react-router';
import { api } from './api';
import { useSession } from './session';
import { CheckoutPage } from './pages/CheckoutPage';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { ShopPage } from './pages/ShopPage';
import { StartPage } from './pages/StartPage';

export function App() {
  const { email, setEmail, cart } = useSession();
  const customer = useQuery({
    queryKey: ['customer', email],
    queryFn: () => api.customer(email!),
    enabled: !!email,
  });
  const itemCount = Object.values(cart).reduce((a, b) => a + b, 0);

  if (!email) return <StartPage />;

  return (
    <div className="app">
      <header className="header">
        <strong className="brand">Fena Shop</strong>
        <nav className="nav">
          <NavLink to="/shop">Shop</NavLink>
          <NavLink to="/checkout">Checkout{itemCount > 0 && ` (${itemCount})`}</NavLink>
          <NavLink to="/orders">My orders</NavLink>
        </nav>
        <div className="who">
          <span title={email}>
            {customer.data
              ? `${customer.data.name} · ${customer.data.orderCurrency} · ${customer.data.deliveryCountry}`
              : email}
          </span>
          <button className="link" onClick={() => setEmail(null)}>
            Switch
          </button>
        </div>
      </header>
      <main className="main">
        <Routes>
          <Route path="/shop" element={<ShopPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderPage />} />
          <Route path="*" element={<Navigate to="/shop" replace />} />
        </Routes>
      </main>
    </div>
  );
}
