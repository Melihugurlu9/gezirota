import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatCurrency, formatDate, formatDurationMinutes } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';
import TripTabs from '../components/TripTabs.jsx';

export default function TripSummaryPage() {
  const { tripId } = useParams();

  const [summary, setSummary] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(true);
  const [busyVenueId, setBusyVenueId] = useState(null);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const loadSummary = useCallback(async () => {
    try {
      const res = await apiRequest(`/api/trips/${tripId}/summary`);
      setSummary(res);
      const initialDrafts = {};
      for (const v of res.visits || []) {
        if (v.canReview) {
          initialDrafts[v.venueId] = {
            rating: v.myReview?.rating || 5,
            comment: v.myReview?.comment || '',
          };
        }
      }
      setDrafts(initialDrafts);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Gezi özeti yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  async function handleSaveReview(venueId) {
    const d = drafts[venueId] || { rating: 5, comment: '' };
    setBusyVenueId(venueId);
    setFeedback({ type: '', text: '' });
    try {
      await apiRequest(`/api/trips/${tripId}/reviews`, {
        method: 'POST',
        body: { venueId, rating: Number(d.rating), comment: d.comment },
      });
      setFeedback({ type: 'success', text: 'Değerlendirmeniz kaydedildi.' });
      await loadSummary();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusyVenueId(null);
    }
  }

  async function handleDeleteReview(reviewId) {
    if (!window.confirm('Yorumunuzu silmek istediğinize emin misiniz?')) return;
    try {
      await apiRequest(`/api/reviews/${reviewId}`, { method: 'DELETE' });
      setFeedback({ type: 'success', text: 'Yorumunuz silindi.' });
      await loadSummary();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  }

  if (loading || !summary) return <div className="card empty-state">Gezi özeti yükleniyor...</div>;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <h1 className="page-title">Gezi Özeti: {summary.trip.name}</h1>
          <p className="form-hint">
            {summary.trip.city} · {formatDate(summary.trip.startDate)} –{' '}
            {formatDate(summary.trip.endDate)}
          </p>
        </div>
        <a
          href={`/api/trips/${tripId}/summary/pdf`}
          className="btn btn-primary"
          target="_blank"
          rel="noopener noreferrer"
        >
          PDF indir
        </a>
      </div>

      <TripTabs tripId={tripId} status={summary.trip.status} />

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      {/* FR-46: Toplamlar ve Harcama */}
      <article className="card">
        <div className="filter-grid">
          <div>
            <div className="form-hint">Planlanan / Ziyaret / Atlanan</div>
            <strong>
              {summary.totals.plannedCount} / {summary.totals.visitedCount} /{' '}
              {summary.totals.skippedCount}
            </strong>
          </div>
          <div>
            <div className="form-hint">Planlanan Toplam Süre</div>
            <strong>{formatDurationMinutes(summary.totals.plannedTotalMinutes)}</strong>
          </div>
          <div>
            <div className="form-hint">Gerçekleşen Süre</div>
            <strong>
              {formatDurationMinutes(summary.totals.actualTotalMinutes)}
              {summary.totals.missingActualCount > 0
                ? ` (${summary.totals.missingActualCount} eksik)`
                : ''}
            </strong>
          </div>
          <div>
            <div className="form-hint">Gerçekleşen Giriş Harcaması</div>
            <strong>{formatCurrency(summary.spending.totalSpentTl)}</strong>
          </div>
        </div>
      </article>

      {/* Ziyaretler ve FR-47 Puan/Yorum */}
      <article className="card stack">
        <h2 className="section-title">Ziyaretler ve Değerlendirmeler</h2>
        {summary.visits.map((v) => {
          const draft = drafts[v.venueId] || { rating: 5, comment: '' };
          return (
            <div key={v.eventId} className="review-item stack">
              <div className="venue-card-top">
                <strong>
                  {v.dayIndex}. Gün · {v.venueName}
                </strong>
                <span className={`pill ${v.visitStatus === 'visited' ? 'pill-accepted' : 'pill-rejected'}`}>
                  {v.visitStatus === 'visited' ? 'Ziyaret Edildi' : 'Atlandı'}
                </span>
              </div>
              <div className="form-hint">
                Planlanan: {formatDurationMinutes(v.plannedMinutes)} · Gerçekleşen:{' '}
                {v.actualMinutes !== null ? formatDurationMinutes(v.actualMinutes) : '—'}
              </div>

              {v.myReview?.hiddenLabel && (
                <span className="pill pill-rejected">{v.myReview.hiddenLabel}</span>
              )}

              {v.canReview && (
                <div className="hours-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                  <select
                    aria-label={`${v.venueName} puanı`}
                    className="form-input"
                    style={{ maxWidth: 110 }}
                    value={draft.rating}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [v.venueId]: { ...draft, rating: Number(e.target.value) },
                      }))
                    }
                  >
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>
                        ★ {n}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    className="form-input"
                    style={{ flex: 1 }}
                    placeholder="Yorum (isteğe bağlı, 10–500 karakter)"
                    value={draft.comment}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [v.venueId]: { ...draft, comment: e.target.value },
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busyVenueId === v.venueId}
                    onClick={() => handleSaveReview(v.venueId)}
                  >
                    {v.myReview ? 'Güncelle' : 'Kaydet'}
                  </button>
                  {v.myReview && (
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      onClick={() => handleDeleteReview(v.myReview.id)}
                    >
                      Sil
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </article>
    </section>
  );
}
