import React, { useCallback, useEffect, useState } from 'react';
import { formatDateTime } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function AdminReviewsPage() {
  const [reviews, setReviews] = useState([]);
  const [venueIdFilter, setVenueIdFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadReviews = useCallback(async () => {
    setLoading(true);
    try {
      const qs = venueIdFilter ? `?venueId=${venueIdFilter}` : '';
      const res = await apiRequest(`/api/admin/reviews${qs}`);
      setReviews(res.reviews || []);
      setError('');
    } catch (err) {
      setError(err.message || 'Yorumlar yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [venueIdFilter]);

  useEffect(() => {
    loadReviews();
  }, [loadReviews]);

  async function toggleHidden(review) {
    try {
      await apiRequest(`/api/admin/reviews/${review.id}`, {
        method: 'PATCH',
        body: { isHidden: !review.isHidden },
      });
      await loadReviews();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Yorum Denetimi</h1>
          <p className="form-hint">Yorumları en yeniden eskiye inceleyin, gizleyin veya geri açın.</p>
        </div>
        <input
          type="number"
          className="form-input"
          style={{ maxWidth: 180 }}
          placeholder="Mekan ID filtrele..."
          value={venueIdFilter}
          onChange={(e) => setVenueIdFilter(e.target.value)}
        />
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card empty-state">Yorumlar yükleniyor...</div>
      ) : reviews.length === 0 ? (
        <div className="card empty-state">Yorum bulunamadı.</div>
      ) : (
        <div className="stack">
          {reviews.map((r) => (
            <article key={r.id} className="card admin-venue-row">
              <div className="admin-venue-info">
                <div className="chip-group" style={{ marginBottom: 4 }}>
                  <span className="pill">{r.venueName} (#{r.venueId})</span>
                  <span className="pill pill-accepted">★ {r.rating}</span>
                  {r.isHidden && <span className="pill pill-rejected">Gizli</span>}
                </div>
                <strong>{r.authorName}</strong> ·{' '}
                <span className="form-hint">{formatDateTime(r.createdAt)}</span>
                {r.comment && <p style={{ margin: '6px 0 0' }}>{r.comment}</p>}
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => toggleHidden(r)}
              >
                {r.isHidden ? 'Geri Aç' : 'Gizle'}
              </button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
