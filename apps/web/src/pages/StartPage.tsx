import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import { ErrorMessage } from '../components/ui';
import { useSession } from '../session';

/** Stand-in for sign-in: the email must belong to an existing customer. */
export function StartPage() {
  const { setEmail } = useSession();
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const customer = await api.customer(value);
      setEmail(customer.email);
      navigate('/shop');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="start">
      <form className="card start-card" onSubmit={submit}>
        <h1>Fena Shop</h1>
        <p className="muted">Enter the email address of your customer account to continue.</p>
        <label>
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="alice@example.com"
          />
        </label>
        <button className="primary" disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        <ErrorMessage error={error} />
        <p className="hint">
          Demo customers: alice@example.com (GB, GBP) · brian.oneill@example.ie (IE, EUR) ·
          chloe.dubois@example.com (GB, EUR) · dara@example.ie (IE, GBP)
        </p>
      </form>
    </main>
  );
}
