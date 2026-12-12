import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CITIES } from '@gezirota/shared/businessRules';
import { formatDate } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function DiscoverPage() {
  const [city, setCity] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadTrips = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (city) params.set('city', city);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      const res = await apiRequest(`/api/discover?${params.toString()}`);
      setTrips(res.trips || []);
      setError('');
    } catch (err) {
      setError(err.message || 'Keşfet listesi yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [city, endDate, startDate]);

  useEffect(() => {
    loadTrips();
  }, [loadTrips]);

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Keşfet</h1>
          <p className="form-hint">Herkese açık planlanmış gezilere katılma isteği gönderin.</p>
        </div>
      </div>

      <article className="card">
        <div className="filter-grid">
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="disc-city" className="form-label">
              Şehir
            </label>
            <select
              id="disc-city"
              className="form-input"
              value={city}
              onChange={(e) => setCity(e.target.value)}
            >
              <option value="">Tümü</option>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="disc-start" className="form-label">
              Başlangıç (En erken)
            </label>
            <input
              id="disc-start"
              type="date"
              className="form-input"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="disc-end" className="form-label">
              Başlangıç (En geç)
            </label>
            <input
              id="disc-end"
              type="date"
              className="form-input"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
        </div>
      </article>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card empty-state">Geziler yükleniyor...</div>
      ) : trips.length === 0 ? (
        <div className="card empty-state">
          <p>Katılınabilecek herkese açık gezi bulunamadı.</p>
        </div>
      ) : (
        <div className="stack">
          {trips.map((t) => (
            <article key={t.tripId} className="card admin-venue-row">
              <div className="admin-venue-info">
                <h2 className="section-title" style={{ margin: '0 0 4px' }}>
                  <Link to={`/kesfet/${t.tripId}`}>{t.name}</Link>
                </h2>
                <p className="form-hint" style={{ margin: 0 }}>
                  {t.city} · {formatDate(t.startDate)} – {formatDate(t.endDate)} · Sahip: {t.ownerName} · Boş yer: {t.availableSpots}
                </p>
              </div>
              <Link to={`/kesfet/${t.tripId}`} className="btn btn-primary">
                Önizle
              </Link>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
