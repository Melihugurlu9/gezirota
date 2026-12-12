import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CITIES } from '@gezirota/shared/businessRules';
import { formatCurrency, formatDurationMinutes } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function AdminVenuesPage() {
  const [city, setCity] = useState(CITIES[0]);
  const [search, setSearch] = useState('');
  const [venues, setVenues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const loadVenues = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        city,
        includePassive: 'true',
        sort: 'name',
      });
      if (search.trim().length >= 2) {
        params.set('search', search.trim());
      }
      const data = await apiRequest(`/api/venues?${params.toString()}`);
      setVenues(data.venues || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Mekanlar yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, [city, search]);

  useEffect(() => {
    loadVenues();
  }, [loadVenues]);

  async function handleToggleStatus(venue) {
    const nextStatus = venue.status === 'active' ? 'passive' : 'active';
    const confirmText =
      nextStatus === 'passive'
        ? `"${venue.name}" mekanını pasif yapmak istediğinize emin misiniz?`
        : `"${venue.name}" mekanını tekrar aktif yapmak istiyor musunuz?`;
    if (!window.confirm(confirmText)) return;

    try {
      await apiRequest(`/api/admin/venues/${venue.id}/status`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      setFeedback({
        type: 'success',
        text: `${venue.name} ${nextStatus === 'passive' ? 'pasif' : 'aktif'} durumuna alındı.`,
      });
      await loadVenues();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  }

  async function handleDelete(venue) {
    if (!window.confirm(`"${venue.name}" mekanını kalıcı olarak silmek istediğinize emin misiniz?`)) {
      return;
    }
    try {
      await apiRequest(`/api/admin/venues/${venue.id}`, { method: 'DELETE' });
      setFeedback({ type: 'success', text: `"${venue.name}" silindi.` });
      await loadVenues();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Mekan Listesi (Yönetici)</h1>
          <p className="form-hint">Mekan ekleyin, düzenleyin, pasifleştirin veya silin.</p>
        </div>
        <Link to="/yonetim/mekanlar/yeni" className="btn btn-primary">
          + Yeni Mekan Ekle
        </Link>
      </div>

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      <article className="card">
        <div className="filter-grid">
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="admin-city" className="form-label">
              Şehir
            </label>
            <select
              id="admin-city"
              className="form-input"
              value={city}
              onChange={(e) => setCity(e.target.value)}
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="admin-search" className="form-label">
              Mekan Adı Ara
            </label>
            <input
              id="admin-search"
              type="text"
              className="form-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="En az 2 karakter..."
            />
          </div>
        </div>
      </article>

      {loading ? (
        <div className="card empty-state">Mekanlar yükleniyor...</div>
      ) : venues.length === 0 ? (
        <div className="card empty-state">
          <p>Aramanıza uygun mekan bulunamadı.</p>
        </div>
      ) : (
        <div className="stack">
          {venues.map((v) => (
            <article key={v.id} className="card admin-venue-row">
              <div className="admin-venue-info">
                <div className="chip-group" style={{ marginBottom: 6 }}>
                  <span className="pill">{v.category}</span>
                  {v.status === 'passive' && <span className="pill pill-rejected">Pasif</span>}
                  {v.transportDataStatus === 'pending' && (
                    <span className="pill pill-pending">Ulaşım verisi bekleniyor</span>
                  )}
                </div>
                <h2 className="section-title" style={{ margin: '0 0 4px' }}>
                  <Link to={`/mekanlar/${v.id}`}>{v.name}</Link>
                </h2>
                <p className="form-hint" style={{ margin: 0 }}>
                  {formatDurationMinutes(v.defaultVisitMinutes)} ·{' '}
                  {v.ticketPriceTl === 0 ? 'Ücretsiz' : formatCurrency(v.ticketPriceTl)}
                </p>
              </div>

              <div className="admin-venue-actions">
                <Link to={`/yonetim/mekanlar/${v.id}/duzenle`} className="btn btn-secondary">
                  Düzenle
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => handleToggleStatus(v)}
                >
                  {v.status === 'active' ? 'Pasifleştir' : 'Aktif Yap'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  onClick={() => handleDelete(v)}
                >
                  Sil
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
