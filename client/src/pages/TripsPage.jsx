import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDate } from '@gezirota/shared/locale';
import { MESSAGES } from '@gezirota/shared/messages';
import { apiRequest } from '../api/client.js';

const STATUS_LABELS = {
  draft: 'Taslak',
  planned: 'Planlandı',
  in_progress: 'Devam Ediyor',
  completed: 'Tamamlandı',
  cancelled: 'İptal Edildi',
};

export default function TripsPage() {
  const [tab, setTab] = useState('active');
  const [data, setData] = useState({ active: [], past: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    apiRequest('/api/trips')
      .then((res) => {
        if (!mounted) return;
        setData({ active: res.active || [], past: res.past || [] });
      })
      .catch((err) => {
        if (mounted) setError(err.message || 'Geziler yüklenemedi.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const list = tab === 'active' ? data.active : data.past;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <h1 className="page-title">Gezilerim</h1>
        <Link to="/gezilerim/yeni" className="btn btn-primary">
          + Yeni gezi
        </Link>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Gezi sekmeleri">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'active'}
          className={`tab-btn${tab === 'active' ? ' active' : ''}`}
          onClick={() => setTab('active')}
        >
          Aktif ({data.active.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'past'}
          className={`tab-btn${tab === 'past' ? ' active' : ''}`}
          onClick={() => setTab('past')}
        >
          Geçmiş ({data.past.length})
        </button>
      </div>

      {loading ? (
        <div className="card empty-state">Geziler yükleniyor...</div>
      ) : list.length === 0 ? (
        <div className="card empty-state">
          <p>{MESSAGES.NO_TRIPS_YET}</p>
          <Link to="/gezilerim/yeni" className="btn btn-primary">
            Yeni gezi
          </Link>
        </div>
      ) : (
        <div className="stack">
          {list.map((trip) => (
            <article key={trip.id} className="card admin-venue-row">
              <div className="admin-venue-info">
                <div className="chip-group" style={{ marginBottom: 6 }}>
                  <span className="pill">{STATUS_LABELS[trip.status] || trip.status}</span>
                  <span className="pill">{trip.userRole === 'owner' ? 'Sahip' : 'Üye'}</span>
                </div>
                <h2 className="section-title" style={{ margin: '0 0 4px' }}>
                  <Link to={`/gezilerim/${trip.id}/plan`}>{trip.name}</Link>
                </h2>
                <p className="form-hint" style={{ margin: 0 }}>
                  {trip.city} · {formatDate(trip.startDate)} – {formatDate(trip.endDate)} ·{' '}
                  {trip.peopleCount} kişi
                </p>
              </div>

              <div className="admin-venue-actions">
                <Link to={`/gezilerim/${trip.id}/plan`} className="btn btn-primary">
                  Planı Aç
                </Link>
                {trip.userRole === 'owner' && trip.status === 'draft' && (
                  <Link to={`/gezilerim/${trip.id}/mekanlar`} className="btn btn-secondary">
                    Mekan Seçimi
                  </Link>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
