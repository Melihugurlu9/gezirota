import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BUSINESS_RULES, VENUE_CATEGORIES } from '@gezirota/shared/businessRules';
import { formatCurrency, formatDurationMinutes } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function TripVenuesPage() {
  const { tripId } = useParams();
  const navigate = useNavigate();

  const [modeTab, setModeTab] = useState('manual'); // manual ("Ben seçeyim") | suggest ("Bana öner")
  const [planData, setPlanData] = useState(null);
  const [catalogVenues, setCatalogVenues] = useState([]);

  // Manuel filtreler (FR-07)
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [priceFilter, setPriceFilter] = useState('all');
  const [minRating, setMinRating] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('rating');

  // Bana öner ilgi alanları (FR-14)
  const [suggestCategories, setSuggestCategories] = useState([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const loadTripAndCatalog = useCallback(async () => {
    try {
      const planRes = await apiRequest(`/api/trips/${tripId}/plan`);
      setPlanData(planRes);

      const params = new URLSearchParams({
        city: planRes.trip.city,
        priceFilter,
        sort,
      });
      if (selectedCategories.length > 0) params.set('categories', selectedCategories.join(','));
      if (minRating) params.set('minRating', minRating);
      if (search.trim().length >= 2) params.set('search', search.trim());

      const vRes = await apiRequest(`/api/venues?${params.toString()}`);
      setCatalogVenues(vRes.venues || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Veriler yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, [minRating, priceFilter, search, selectedCategories, sort, tripId]);

  useEffect(() => {
    loadTripAndCatalog();
  }, [loadTripAndCatalog]);

  async function handleAddVenue(venueId) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/list`, {
        method: 'POST',
        body: { venueId },
      });
      setPlanData(updated);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveVenue(venueId) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/list/${venueId}`, {
        method: 'DELETE',
      });
      setPlanData(updated);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleSuggest() {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/suggest`, {
        method: 'POST',
        body: { categories: suggestCategories },
      });
      setPlanData(updated);
      setFeedback({
        type: 'success',
        text: `${updated.suggestedAddedCount} mekan gezi listenize önerildi.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateRoute(confirmOverwrite = false) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const res = await apiRequest(`/api/trips/${tripId}/route`, {
        method: 'POST',
        body: { confirmOverwrite },
      });
      if (res.requiresConfirmation) {
        setBusy(false);
        if (window.confirm(res.message)) {
          await handleGenerateRoute(true);
        }
        return;
      }
      navigate(`/gezilerim/${tripId}/plan`);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !planData) {
    return <div className="card empty-state">Mekan seçimi yükleniyor...</div>;
  }

  const listVenueIds = new Set((planData.tripList || []).map((i) => i.venueId));
  const maxAllowed = planData.days.length * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to={`/gezilerim/${tripId}/plan`} className="form-hint">
            ← Gezi planına git
          </Link>
          <h1 className="page-title">Mekan Seçimi: {planData.trip.name}</h1>
          <p className="form-hint">
            {planData.trip.city} · Gezi Listesi: {planData.tripList.length} / {maxAllowed} mekan
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => handleGenerateRoute(false)}
        >
          Rotayı oluştur
        </button>
      </div>

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      {/* Seçilen Mekanlar (Gezi Listesi) */}
      <article className="card">
        <h2 className="section-title">Gezi Listesi ({planData.tripList.length})</h2>
        {planData.tripList.length === 0 ? (
          <p className="form-hint">Henüz mekan seçilmedi. Aşağıdan ekleyin veya öneri alın.</p>
        ) : (
          <div className="chip-group">
            {planData.tripList.map((item) => (
              <div
                key={item.venueId}
                className="pill"
                style={{ gap: 8, padding: '6px 12px', minHeight: 44 }}
              >
                <span>{item.venue.name}</span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ minHeight: 32, minWidth: 32, padding: '0 8px' }}
                  disabled={busy}
                  onClick={() => handleRemoveVenue(item.venueId)}
                >
                  Çıkar
                </button>
              </div>
            ))}
          </div>
        )}
      </article>

      {/* Ben seçeyim / Bana öner sekmeleri */}
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'manual'}
          className={`tab-btn${modeTab === 'manual' ? ' active' : ''}`}
          onClick={() => setModeTab('manual')}
        >
          Ben seçeyim
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'suggest'}
          className={`tab-btn${modeTab === 'suggest' ? ' active' : ''}`}
          onClick={() => setModeTab('suggest')}
        >
          Bana öner
        </button>
      </div>

      {modeTab === 'suggest' ? (
        <article className="card stack">
          <h2 className="section-title">İlgi Alanlarınızı Seçin (FR-14)</h2>
          <p className="form-hint">
            Sistem en yüksek puanlı uygun mekanları günlük zaman aralıklarınızın %60&apos;ına kadar
            otomatik ekler.
          </p>
          <div className="chip-group">
            {VENUE_CATEGORIES.map((cat) => {
              const active = suggestCategories.includes(cat);
              return (
                <button
                  key={cat}
                  type="button"
                  className={`chip-btn${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() =>
                    setSuggestCategories((prev) =>
                      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
                    )
                  }
                >
                  {cat}
                </button>
              );
            })}
          </div>
          <div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={handleSuggest}
            >
              Öner
            </button>
          </div>
        </article>
      ) : (
        <>
          <article className="card">
            <div className="filter-grid">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="tv-search" className="form-label">
                  Mekan Ara
                </label>
                <input
                  id="tv-search"
                  type="text"
                  className="form-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="En az 2 karakter..."
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="tv-price" className="form-label">
                  Ücret
                </label>
                <select
                  id="tv-price"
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
                <label htmlFor="tv-rating" className="form-label">
                  En Düşük Puan
                </label>
                <select
                  id="tv-rating"
                  className="form-input"
                  value={minRating}
                  onChange={(e) => setMinRating(e.target.value)}
                >
                  <option value="">Tümü</option>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n} ve üzeri
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="tv-sort" className="form-label">
                  Sıralama
                </label>
                <select
                  id="tv-sort"
                  className="form-input"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  <option value="rating">Puan</option>
                  <option value="name">Ad (A–Z)</option>
                </select>
              </div>
            </div>

            <div className="chip-group" style={{ marginTop: 12 }}>
              {VENUE_CATEGORIES.map((cat) => {
                const active = selectedCategories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    className={`chip-btn${active ? ' active' : ''}`}
                    aria-pressed={active}
                    onClick={() =>
                      setSelectedCategories((prev) =>
                        prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
                      )
                    }
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </article>

          <div className="venue-grid">
            {catalogVenues.map((v) => {
              const inList = listVenueIds.has(v.id);
              return (
                <article key={v.id} className="card venue-card">
                  <div className="venue-card-top">
                    <span className="pill">{v.category}</span>
                    {v.ratingAvg !== null ? (
                      <span className="pill pill-accepted">★ {v.ratingAvg.toFixed(1)}</span>
                    ) : (
                      <span className="pill">Henüz puan yok</span>
                    )}
                  </div>
                  <h3 className="section-title" style={{ margin: '8px 0 4px' }}>
                    <Link to={`/mekanlar/${v.id}`}>{v.name}</Link>
                  </h3>
                  <p className="form-hint" style={{ marginBottom: 10 }}>
                    {formatDurationMinutes(v.defaultVisitMinutes)} ·{' '}
                    {v.ticketPriceTl === 0 ? 'Ücretsiz' : formatCurrency(v.ticketPriceTl)}
                  </p>
                  <div style={{ marginTop: 'auto' }}>
                    {inList ? (
                      <button
                        type="button"
                        className="btn btn-danger-outline btn-full"
                        disabled={busy}
                        onClick={() => handleRemoveVenue(v.id)}
                      >
                        Çıkar
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary btn-full"
                        disabled={busy || v.transportDataStatus === 'pending'}
                        onClick={() => handleAddVenue(v.id)}
                      >
                        {v.transportDataStatus === 'pending'
                          ? 'Ulaşım verisi bekleniyor'
                          : 'Gezime ekle'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
