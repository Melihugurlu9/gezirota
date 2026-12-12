import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { validateRegistrationInput } from '@gezirota/shared/validation';
import { useAuth } from '../context/AuthContext.jsx';

export default function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    // İstemci tarafı ön doğrulama (sunucu tarafı da NFR-06 gereği zorunlu doğrular)
    const validation = validateRegistrationInput({ fullName, email, password, passwordConfirm });
    if (!validation.valid) {
      setFieldErrors(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const data = await register({ fullName, email, password, passwordConfirm });
      navigate(data.redirectTo || '/gezilerim', { replace: true });
    } catch (err) {
      if (err.fieldErrors) {
        setFieldErrors(err.fieldErrors);
      }
      setError(err.message || 'Kayıt işlemi tamamlanamadı.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-main">
      <section className="card auth-card" aria-labelledby="register-heading">
        <h1 id="register-heading" className="page-title" style={{ marginBottom: 8 }}>
          GeziRota Hesabı Oluştur
        </h1>
        <p className="form-hint" style={{ marginBottom: 18 }}>
          Ücretsiz gezgin hesabınızı oluşturup hemen rota planlamaya başlayın.
        </p>

        {error && !Object.keys(fieldErrors).length && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div className="form-group">
            <label htmlFor="reg-fullname" className="form-label">
              Ad Soyad
            </label>
            <input
              id="reg-fullname"
              name="fullName"
              type="text"
              autoComplete="name"
              className={`form-input${fieldErrors.fullName ? ' has-error' : ''}`}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Örn. Ayşe Yılmaz"
              required
            />
            {fieldErrors.fullName && (
              <p className="field-error" role="alert">
                {fieldErrors.fullName}
              </p>
            )}
          </div>

          <div className="form-group">
            <label htmlFor="reg-email" className="form-label">
              E-posta
            </label>
            <input
              id="reg-email"
              name="email"
              type="email"
              autoComplete="email"
              className={`form-input${fieldErrors.email ? ' has-error' : ''}`}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ornek@eposta.com"
              required
            />
            {fieldErrors.email && (
              <p className="field-error" role="alert">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div className="form-group">
            <label htmlFor="reg-password" className="form-label">
              Şifre
            </label>
            <input
              id="reg-password"
              name="password"
              type="password"
              autoComplete="new-password"
              className={`form-input${fieldErrors.password ? ' has-error' : ''}`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <p className="form-hint">8–64 karakter, en az bir harf ve en az bir rakam.</p>
            {fieldErrors.password && (
              <p className="field-error" role="alert">
                {fieldErrors.password}
              </p>
            )}
          </div>

          <div className="form-group">
            <label htmlFor="reg-password-confirm" className="form-label">
              Şifre Tekrarı
            </label>
            <input
              id="reg-password-confirm"
              name="passwordConfirm"
              type="password"
              autoComplete="new-password"
              className={`form-input${fieldErrors.passwordConfirm ? ' has-error' : ''}`}
              value={passwordConfirm}
              onChange={(e) => setPasswordConfirm(e.target.value)}
              required
            />
            {fieldErrors.passwordConfirm && (
              <p className="field-error" role="alert">
                {fieldErrors.passwordConfirm}
              </p>
            )}
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
            {submitting ? 'Hesap oluşturuluyor...' : 'Kayıt Ol'}
          </button>
        </form>

        <p style={{ marginTop: 18, marginBottom: 0, textAlign: 'center', fontSize: '0.95rem' }}>
          Zaten hesabınız var mı?{' '}
          <Link to="/giris" style={{ fontWeight: 600 }}>
            Giriş yap
          </Link>
        </p>
      </section>
    </main>
  );
}
