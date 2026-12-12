import React, { useEffect, useState } from 'react';
import { USER_ROLES } from '@gezirota/shared/businessRules';
import { formatDate, formatDateTime } from '@gezirota/shared/locale';
import { validateFullName, validatePasswordChangeInput } from '@gezirota/shared/validation';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const REQUEST_STATUS_LABELS = {
  pending: 'Beklemede',
  accepted: 'Kabul Edildi',
  rejected: 'Reddedildi',
  withdrawn: 'Geri Çekildi',
  expired: 'Süresi Doldu',
};

export default function ProfilePage() {
  const { user, setUser } = useAuth();

  const [fullName, setFullName] = useState(user?.fullName || '');
  const [joinRequests, setJoinRequests] = useState([]);
  const [loadingProfile, setLoadingProfile] = useState(true);

  const [nameError, setNameError] = useState('');
  const [nameSuccess, setNameSuccess] = useState('');
  const [savingName, setSavingName] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [pwErrors, setPwErrors] = useState({});
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  useEffect(() => {
    let mounted = true;
    apiRequest('/api/profile')
      .then((data) => {
        if (!mounted) return;
        if (data.user) {
          setFullName(data.user.fullName);
          setUser(data.user);
        }
        setJoinRequests(data.joinRequests || []);
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoadingProfile(false);
      });
    return () => {
      mounted = false;
    };
  }, [setUser]);

  async function handleProfileSubmit(e) {
    e.preventDefault();
    setNameError('');
    setNameSuccess('');

    const err = validateFullName(fullName);
    if (err) {
      setNameError(err);
      return;
    }

    setSavingName(true);
    try {
      const data = await apiRequest('/api/profile', {
        method: 'PATCH',
        body: { fullName },
      });
      setUser(data.user);
      setFullName(data.user.fullName);
      setNameSuccess(data.message || 'Profil bilgileriniz güncellendi.');
    } catch (apiErr) {
      setNameError(apiErr.fieldErrors?.fullName || apiErr.message);
    } finally {
      setSavingName(false);
    }
  }

  async function handlePasswordSubmit(e) {
    e.preventDefault();
    setPwErrors({});
    setPwError('');
    setPwSuccess('');

    const validation = validatePasswordChangeInput({
      currentPassword,
      newPassword,
      newPasswordConfirm,
    });
    if (!validation.valid) {
      setPwErrors(validation.fieldErrors);
      return;
    }

    setSavingPw(true);
    try {
      const data = await apiRequest('/api/profile/password', {
        method: 'PUT',
        body: { currentPassword, newPassword, newPasswordConfirm },
      });
      setPwSuccess(data.message || 'Şifreniz güncellendi.');
      setCurrentPassword('');
      setNewPassword('');
      setNewPasswordConfirm('');
    } catch (apiErr) {
      if (apiErr.fieldErrors) setPwErrors(apiErr.fieldErrors);
      setPwError(apiErr.message);
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">Profil</h1>
      </div>

      <div className="profile-grid stack">
        {/* FR-05.1: Ad Soyad güncelleme, E-posta salt okunur */}
        <article className="card">
          <h2 className="section-title">Hesap Bilgileri</h2>

          {nameSuccess && (
            <div className="alert alert-success" role="status">
              {nameSuccess}
            </div>
          )}

          <form onSubmit={handleProfileSubmit} noValidate>
            <div className="form-group">
              <label htmlFor="profile-fullname" className="form-label">
                Ad Soyad
              </label>
              <input
                id="profile-fullname"
                type="text"
                className={`form-input${nameError ? ' has-error' : ''}`}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
              {nameError && (
                <p className="field-error" role="alert">
                  {nameError}
                </p>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="profile-email" className="form-label">
                E-posta
              </label>
              <input
                id="profile-email"
                type="email"
                className="form-input"
                value={user?.email || ''}
                readOnly
                disabled
              />
              <p className="form-hint">E-posta adresi değiştirilemez.</p>
            </div>

            <button type="submit" className="btn btn-primary" disabled={savingName}>
              {savingName ? 'Kaydediliyor...' : 'Bilgileri Güncelle'}
            </button>
          </form>
        </article>

        {/* FR-05.2: Şifre değiştirme */}
        <article className="card">
          <h2 className="section-title">Şifre Değiştir</h2>

          {pwSuccess && (
            <div className="alert alert-success" role="status">
              {pwSuccess}
            </div>
          )}
          {pwError && !Object.keys(pwErrors).length && (
            <div className="alert alert-error" role="alert">
              {pwError}
            </div>
          )}

          <form onSubmit={handlePasswordSubmit} noValidate>
            <div className="form-group">
              <label htmlFor="pw-current" className="form-label">
                Mevcut Şifre
              </label>
              <input
                id="pw-current"
                type="password"
                autoComplete="current-password"
                className={`form-input${pwErrors.currentPassword ? ' has-error' : ''}`}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
              {pwErrors.currentPassword && (
                <p className="field-error" role="alert">
                  {pwErrors.currentPassword}
                </p>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="pw-new" className="form-label">
                Yeni Şifre
              </label>
              <input
                id="pw-new"
                type="password"
                autoComplete="new-password"
                className={`form-input${pwErrors.newPassword ? ' has-error' : ''}`}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
              <p className="form-hint">
                8–64 karakter, en az bir harf ve en az bir rakam; mevcut şifreyle aynı olamaz.
              </p>
              {pwErrors.newPassword && (
                <p className="field-error" role="alert">
                  {pwErrors.newPassword}
                </p>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="pw-confirm" className="form-label">
                Yeni Şifre Tekrarı
              </label>
              <input
                id="pw-confirm"
                type="password"
                autoComplete="new-password"
                className={`form-input${pwErrors.newPasswordConfirm ? ' has-error' : ''}`}
                value={newPasswordConfirm}
                onChange={(e) => setNewPasswordConfirm(e.target.value)}
                required
              />
              {pwErrors.newPasswordConfirm && (
                <p className="field-error" role="alert">
                  {pwErrors.newPasswordConfirm}
                </p>
              )}
            </div>

            <button type="submit" className="btn btn-primary" disabled={savingPw}>
              {savingPw ? 'Güncelleniyor...' : 'Şifreyi Değiştir'}
            </button>
          </form>
        </article>
      </div>

      {/* FR-05.3: Kullanıcının gönderdiği katılma istekleri (sadece Gezgin için) */}
      {user?.role === USER_ROLES.TRAVELER && (
        <article className="card">
          <h2 className="section-title">Gönderdiğim Katılma İstekleri</h2>
          {loadingProfile ? (
            <p className="form-hint">Yükleniyor...</p>
          ) : joinRequests.length === 0 ? (
            <p className="form-hint">Henüz gönderdiğiniz bir katılma isteği bulunmuyor.</p>
          ) : (
            <div className="stack">
              {joinRequests.map((req) => (
                <div
                  key={req.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '12px 14px',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <strong>{req.tripName}</strong> ({req.tripCity})
                    <div className="form-hint">
                      {formatDate(req.tripStartDate)} – {formatDate(req.tripEndDate)} · Gönderim:{' '}
                      {formatDateTime(req.createdAt)}
                    </div>
                    {req.rejectionReason && (
                      <div className="form-hint">Gerekçe: {req.rejectionReason}</div>
                    )}
                  </div>
                  <span className={`pill pill-${req.status}`}>
                    {REQUEST_STATUS_LABELS[req.status] || req.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </article>
      )}
    </section>
  );
}
