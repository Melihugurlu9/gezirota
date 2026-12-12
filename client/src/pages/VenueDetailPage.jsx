import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatCurrency, formatDateTime, formatDurationMinutes } from '@gezirota/shared/locale';
import { DAY_KEYS, DAY_LABELS_TR } from '@gezirota/shared/venueValidation';
import { apiRequest } from '../api/client.js';
import VenueMap from '../components/VenueMap.jsx';

export default function VenueDetailPage() {
  const { id } = useParams();
  const [detail, setDetail] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    apiRequest(`/api/venues/${id}?page=${page}`)
      .then((data) => {
        if (!mounted) return;
        setDetail(data);
        setError('');
      })
      .catch((err) => {
        if (!mounted) return;
        setError(err.message || 'Mekan detayı yüklenemedi.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [id, page]);

  if (loading) {
    return <div className="card empty-state">Mekan detayı yükleniyor...</div>;
  }

  if (error || !detail?.venue) {
    return (
      <section className="card">
        <div className="alert alert-error" role="alert">
          {error || 'Mekan bulunamadı.'}
        </div>
        <Link to="/mekanlar" className="btn btn-secondary">
          Mekanlara Dön
        </Link>
      </section>
    );
  }

  const { venue, reviews, pagination } = detail;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/mekanlar" className="form-hint" style={{ display: 'inline-block', marginBottom: 6 }}>
            ← Mekanlara dön
          </Link>
          <h1 className="page-title">{venue.name}</h1>
          <p className="form-hint">
            {venue.city} · {venue.category}
          </p>
        </div>

        <div className="chip-group">
          {venue.ratingAvg !== null ? (
            <span className="pill pill-accepted">
              ★ {venue.ratingAvg.toFixed(1)} ({venue.reviewCount} yorum)
            </span>
          ) : (
            <span className="pill">Henüz puan yok</span>
          )}
          {venue.transportDataStatus === 'pending' && (
            <span className="pill pill-rejected">Ulaşım verisi bekleniyor</span>
          )}
        </div>
      </div>

      <div className="profile-grid stack">
        <article className="card stack">
          <div>
            <h2 className="section-title">Genel Bilgiler</h2>
            {venue.description && <p style={{ margin: '0 0 12px' }}>{venue.description}</p>}

            <dl className="info-list">
              <div>
                <dt>Varsayılan Ziyaret Süresi</dt>
                <dd>{formatDurationMinutes(venue.defaultVisitMinutes)}</dd>
              </div>
              <div>
                <dt>Giriş Ücreti (Tam Bilet)</dt>
                <dd>{venue.ticketPriceTl === 0 ? 'Ücretsiz' : formatCurrency(venue.ticketPriceTl)}</dd>
              </div>
              {venue.seasonStart && venue.seasonEnd && (
                <div>
                  <dt>Mevsim Kısıtı</dt>
                  <dd>
                    {venue.seasonStart} – {venue.seasonEnd}
                  </dd>
                </div>
              )}
              {venue.specialTimeStart && venue.specialTimeEnd && (
                <div>
                  <dt>Özel Saat Kısıtı</dt>
                  <dd>
                    {venue.specialTimeStart} – {venue.specialTimeEnd}
                  </dd>
                </div>
              )}
              {venue.isPlaceholderData && (
                <div>
                  <dt>Veri Notu</dt>
                  <dd>Temsili saat/ücret verisi içerir</dd>
                </div>
              )}
            </dl>
          </div>

          <div>
            <h2 className="section-title">Açılış Saatleri</h2>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Gün</th>
                    <th>Saatler</th>
                  </tr>
                </thead>
                <tbody>
                  {DAY_KEYS.map((dayKey) => {
                    const h = venue.openingHours?.[dayKey];
                    return (
                      <tr key={dayKey}>
                        <td>{DAY_LABELS_TR[dayKey]}</td>
                        <td>
                          {!h || h.closed ? (
                            <span className="pill pill-rejected">Kapalı</span>
                          ) : h.open === '00:00' && h.close === '23:59' ? (
                            '24 saat açık (00:00–23:59)'
                          ) : (
                            `${h.open}–${h.close}`
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </article>

        <article className="card">
          <h2 className="section-title">Konum</h2>
          <VenueMap
            latitude={venue.latitude}
            longitude={venue.longitude}
            label={venue.name}
            height={320}
          />
          <p className="form-hint" style={{ marginTop: 8 }}>
            Koordinatlar: {venue.latitude.toFixed(4)}, {venue.longitude.toFixed(4)}
          </p>
        </article>
      </div>

      {/* FR-08.3: Yorumlar en yeniden eskiye, sayfa başına 10 */}
      <article className="card">
        <h2 className="section-title">Yorumlar ({pagination.totalCount})</h2>
        {reviews.length === 0 ? (
          <p className="form-hint">Bu mekan için henüz yorum yapılmamış.</p>
        ) : (
          <div className="stack">
            {reviews.map((r) => (
              <div key={r.id} className="review-item">
                <div className="venue-card-top">
                  <strong>{r.authorName}</strong>
                  <span className="pill pill-accepted">★ {r.rating}</span>
                </div>
                {r.comment && <p style={{ margin: '6px 0' }}>{r.comment}</p>}
                <span className="form-hint">{formatDateTime(r.createdAt)}</span>
              </div>
            ))}
          </div>
        )}

        {pagination.totalPages > 1 && (
          <div className="pagination-bar">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Önceki
            </button>
            <span className="form-hint">
              Sayfa {pagination.page} / {pagination.totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Sonraki
            </button>
          </div>
        )}
      </article>
    </section>
  );
}
