import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CITIES, VENUE_CATEGORIES } from '@gezirota/shared/businessRules';
import { formatCurrency, formatDurationMinutes } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function VenuesPage() {
  const [city, setCity] = useState(CITIES[0]);
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [priceFilter, setPriceFilter] = useState('all');
  const [minRating, setMinRating] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('rating');

  const [venues, setVenues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchVenues = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('city', city);
      params.set('priceFilter', priceFilter);
      params.set('sort', sort);
      if (selectedCategories.length > 0) {
        params.set('categories', selectedCategories.join(','));
      }
      if (minRating) {
        params.set('minRating', minRating);
      }
      if (search.trim().length >= 2) {
        params.set('search', search.trim());
      }

      const data = await apiRequest(`/api/venues?${params.toString()}`);
      setVenues(data.venues || []);
    } catch (err) {
      setError(err.message || 'Mekanlar yüklenemedi.');
      setVenues([]);
    } finally {
      setLoading(false);
    }
  }, [city, minRating, priceFilter, search, selectedCategories, sort]);

  useEffect(() => {
    fetchVenues();
  }, [fetchVenues]);

  function toggleCategory(category) {
    setSelectedCategories((prev) =>
      prev.includes(category) ? prev.filter((c) => c !== category) : [...prev, category],
    );
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Mekanlar</h1>
          <p className="form-hint">5 şehirde seçkin gezilecek yerleri keşfedin ve filtreleyin.</p>
        </div>
      </div>

      {/* Filtre Paneli (FR-07) */}
      <article className="card">
        <div className="filter-grid">
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="venue-city" className="form-label">
              Şehir
            </label>
            <select
              id="venue-city"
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
            <label htmlFor="venue-search" className="form-label">
              Mekan Adı Ara
            </label>
            <input
              id="venue-search"
              type="text"
              className="form-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="En az 2 karakter yazın..."
            />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="venue-price" className="form-label">
              Ücret
            </label>
            <select
              id="venue-price"
              className="form-input"
              value={priceFilter}
              onChange={(e) => setPriceFilter(e.target.value)}
            >
              <option value="all">Tümü</option>
              <option value="free">Ücretsiz</option>
              <option value="paid">Ücretli</option>
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="venue-rating" className="form-label">
              En Düşük Puan
            </label>
            <select
              id="venue-rating"
              className="form-input"
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
            >
              <option value="">Tümü</option>
              <option value="5">5 ve üzeri</option>
              <option value="4">4 ve üzeri</option>
              <option value="3">3 ve üzeri</option>
              <option value="2">2 ve üzeri</option>
              <option value="1">1 ve üzeri</option>
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="venue-sort" className="form-label">
              Sıralama
            </label>
            <select
              id="venue-sort"
              className="form-input"
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="rating">Puan (Yüksekten Düşüğe)</option>
              <option value="name">Ad (A–Z)</option>
            </select>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <span className="form-label" style={{ display: 'block', marginBottom: 8 }}>
            Kategoriler (Çoklu seçim)
          </span>
          <div className="chip-group">
            {VENUE_CATEGORIES.map((cat) => {
              const active = selectedCategories.includes(cat);
              return (
                <button
                  key={cat}
                  type="button"
                  className={`chip-btn${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => toggleCategory(cat)}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>
      </article>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card empty-state">Mekanlar yükleniyor...</div>
      ) : venues.length === 0 ? (
        <div className="card empty-state">
          <p>Aramanıza uygun mekan bulunamadı.</p>
        </div>
      ) : (
        <div className="venue-grid">
          {venues.map((v) => (
            <article key={v.id} className="card venue-card">
              <div className="venue-card-top">
                <span className="pill">{v.category}</span>
                {v.ratingAvg !== null ? (
                  <span className="pill pill-accepted">
                    ★ {v.ratingAvg.toFixed(1)} ({v.reviewCount})
                  </span>
                ) : (
                  <span className="pill">Henüz puan yok</span>
                )}
              </div>

              <h2 className="section-title" style={{ margin: '10px 0 6px' }}>
                <Link to={`/mekanlar/${v.id}`}>{v.name}</Link>
              </h2>

              <p className="form-hint" style={{ marginBottom: 10 }}>
                Varsayılan süre: {formatDurationMinutes(v.defaultVisitMinutes)} ·{' '}
                {v.ticketPriceTl === 0 ? 'Ücretsiz' : formatCurrency(v.ticketPriceTl)}
              </p>

              <div className="chip-group" style={{ marginBottom: 12 }}>
                {v.seasonStart && v.seasonEnd && (
                  <span className="pill pill-pending">
                    Mevsimlik ({v.seasonStart}–{v.seasonEnd})
                  </span>
                )}
                {v.specialTimeStart && v.specialTimeEnd && (
                  <span className="pill pill-pending">
                    Özel saatli ({v.specialTimeStart}–{v.specialTimeEnd})
                  </span>
                )}
                {v.transportDataStatus === 'pending' && (
                  <span className="pill pill-rejected">Ulaşım verisi bekleniyor</span>
                )}
              </div>

              <div style={{ marginTop: 'auto' }}>
                <Link to={`/mekanlar/${v.id}`} className="btn btn-secondary btn-full">
                  Detayı Gör
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
