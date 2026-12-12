import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { isSafeReturnPath } from '@gezirota/shared/validation';
import { useAuth } from '../context/AuthContext.jsx';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const params = new URLSearchParams(location.search);
  const rawReturnTo = params.get('returnTo');
  const returnTo = isSafeReturnPath(rawReturnTo) ? rawReturnTo : undefined;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setFieldErrors({});
    setSubmitting(true);

    try {
      const data = await login({ email, password, returnTo });
      navigate(data.redirectTo || '/gezilerim', { replace: true });
    } catch (err) {
      setError(err.message || 'Giriş yapılamadı.');
      if (err.fieldErrors) setFieldErrors(err.fieldErrors);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-main">
      <section className="card auth-card" aria-labelledby="login-heading">
        <h1 id="login-heading" className="page-title" style={{ marginBottom: 8 }}>
          GeziRota&apos;ya Giriş Yap
        </h1>
        <p className="form-hint" style={{ marginBottom: 18 }}>
          Gezilerinize kaldığınız yerden devam etmek için hesabınızla giriş yapın.
        </p>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div className="form-group">
            <label htmlFor="login-email" className="form-label">
              E-posta
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              className={`form-input${fieldErrors.email ? ' has-error' : ''}`}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ornek@eposta.com"
              required
            />
            {fieldErrors.email && <p className="field-error">{fieldErrors.email}</p>}
          </div>

          <div className="form-group">
            <label htmlFor="login-password" className="form-label">
              Şifre
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              className={`form-input${fieldErrors.password ? ' has-error' : ''}`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            {fieldErrors.password && <p className="field-error">{fieldErrors.password}</p>}
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
            {submitting ? 'Giriş yapılıyor...' : 'Giriş Yap'}
          </button>
        </form>

        <p style={{ marginTop: 18, marginBottom: 0, textAlign: 'center', fontSize: '0.95rem' }}>
          Hesabınız yok mu?{' '}
          <Link to="/kayit" style={{ fontWeight: 600 }}>
            Kayıt ol
          </Link>
        </p>
      </section>
    </main>
  );
}
