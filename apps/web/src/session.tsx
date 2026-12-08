import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

/**
 * No authentication: the customer is identified by the email they enter, kept in
 * localStorage. The cart is kept per email so switching customers does not mix carts.
 */
export type Cart = Record<string, number>;

interface Session {
  email: string | null;
  setEmail: (email: string | null) => void;
  cart: Cart;
  setQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
}

const SessionContext = createContext<Session | null>(null);
const EMAIL_KEY = 'fena.email';
const cartKey = (email: string) => `fena.cart.${email.toLowerCase()}`;

function readCart(email: string | null): Cart {
  if (!email) return {};
  try {
    return JSON.parse(localStorage.getItem(cartKey(email)) ?? '{}') as Cart;
  } catch {
    return {};
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [email, setEmailState] = useState<string | null>(() => localStorage.getItem(EMAIL_KEY));
  const [cart, setCart] = useState<Cart>(() => readCart(localStorage.getItem(EMAIL_KEY)));

  useEffect(() => {
    if (email) localStorage.setItem(cartKey(email), JSON.stringify(cart));
  }, [email, cart]);

  const setEmail = useCallback((next: string | null) => {
    if (next) localStorage.setItem(EMAIL_KEY, next);
    else localStorage.removeItem(EMAIL_KEY);
    setEmailState(next);
    setCart(readCart(next));
  }, []);

  const setQuantity = useCallback((productId: string, quantity: number) => {
    setCart((c) => {
      const next = { ...c };
      if (quantity <= 0) delete next[productId];
      else next[productId] = quantity;
      return next;
    });
  }, []);

  const clearCart = useCallback(() => setCart({}), []);

  return (
    <SessionContext.Provider value={{ email, setEmail, cart, setQuantity, clearCart }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
