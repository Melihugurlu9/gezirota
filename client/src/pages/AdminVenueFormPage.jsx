import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BUSINESS_RULES, CITIES, VENUE_CATEGORIES } from '@gezirota/shared/businessRules';
import { DAY_KEYS, DAY_LABELS_TR, validateVenueInput } from '@gezirota/shared/venueValidation';
import { apiRequest } from '../api/client.js';
import VenueMap from '../components/VenueMap.jsx';

function buildDefaultOpeningHours() {
  const hours = {};
  for (const dayKey of DAY_KEYS) {
    hours[dayKey] = { closed: false, is24Hours: false, open: '09:00', close: '18:00' };
  }
  return hours;
}

const CITY_CENTER_DEFAULTS = {
  İstanbul: { latitude: 41.0082, longitude: 28.9784 },
  Antalya: { latitude: 36.8841, longitude: 30.7056 },
  'Nevşehir (Kapadokya)': { latitude: 38.6431, longitude: 34.8289 },
  İzmir: { latitude: 38.4192, longitude: 27.1287 },
  Muğla: { latitude: 37.0344, longitude: 27.4305 },
};

export default function AdminVenueFormPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [city, setCity] = useState(CITIES[0]);
  const [category, setCategory] = useState(VENUE_CATEGORIES[0]);
  const [latitude, setLatitude] = useState(CITY_CENTER_DEFAULTS[CITIES[0]].latitude);
  const [longitude, setLongitude] = useState(CITY_CENTER_DEFAULTS[CITIES[0]].longitude);
  const [openingHours, setOpeningHours] = useState(buildDefaultOpeningHours);
  const [defaultVisitMinutes, setDefaultVisitMinutes] = useState(60);
  const [ticketPriceTl, setTicketPriceTl] = useState(0);
  const [seasonStart, setSeasonStart] = useState('');
  const [seasonEnd, setSeasonEnd] = useState('');
  const [specialTimeStart, setSpecialTimeStart] = useState('');
  const [specialTimeEnd, setSpecialTimeEnd] = useState('');
  const [description, setDescription] = useState('');

  const [loading, setLoading] = useState(isEdit);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  useEffect(() => {
    if (!isEdit) return undefined;
    let mounted = true;
    apiRequest(`/api/venues/${id}`)
      .then((data) => {
        if (!mounted || !data.venue) return;
        const v = data.venue;
        setName(v.name);
        setCity(v.city);
        setCategory(v.category);
        setLatitude(v.latitude);
        setLongitude(v.longitude);

        const mappedHours = {};
        for (const dayKey of DAY_KEYS) {
          const entry = v.openingHours?.[dayKey] || { closed: true };
          mappedHours[dayKey] = {
            closed: Boolean(entry.closed),
            is24Hours: entry.open === '00:00' && entry.close === '23:59',
            open: entry.open || '09:00',
            close: entry.close || '18:00',
          };
        }
        setOpeningHours(mappedHours);
        setDefaultVisitMinutes(v.defaultVisitMinutes);
        setTicketPriceTl(v.ticketPriceTl);
        setSeasonStart(v.seasonStart || '');
        setSeasonEnd(v.seasonEnd || '');
        setSpecialTimeStart(v.specialTimeStart || '');
        setSpecialTimeEnd(v.specialTimeEnd || '');
        setDescription(v.description || '');
      })
      .catch((err) => {
        if (mounted) setError(err.message || 'Mekan bilgileri yüklenemedi.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [id, isEdit]);

  function handleCityChange(nextCity) {
    setCity(nextCity);
    if (!isEdit && CITY_CENTER_DEFAULTS[nextCity]) {
      setLatitude(CITY_CENTER_DEFAULTS[nextCity].latitude);
      setLongitude(CITY_CENTER_DEFAULTS[nextCity].longitude);
    }
  }

  function handleCategoryChange(nextCategory) {
    setCategory(nextCategory);
    if (nextCategory === 'Plaj ve koy' && !seasonStart && !seasonEnd) {
      setSeasonStart(BUSINESS_RULES.BR07_DEFAULT_BEACH_SEASON_START);
      setSeasonEnd(BUSINESS_RULES.BR07_DEFAULT_BEACH_SEASON_END);
    }
  }

  function updateDayHour(dayKey, patch) {
    setOpeningHours((prev) => ({
      ...prev,
      [dayKey]: { ...prev[dayKey], ...patch },
    }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setFieldErrors({});

    const payload = {
      name,
      city,
      category,
      latitude: Number(latitude),
      longitude: Number(longitude),
      openingHours,
      defaultVisitMinutes: Number(defaultVisitMinutes),
      ticketPriceTl: Number(ticketPriceTl),
      seasonStart: seasonStart.trim() || null,
      seasonEnd: seasonEnd.trim() || null,
      specialTimeStart: specialTimeStart.trim() || null,
      specialTimeEnd: specialTimeEnd.trim() || null,
      description,
    };

    const validation = validateVenueInput(payload, { isUpdate: isEdit });
    if (!validation.valid) {
      setFieldErrors(validation.fieldErrors);
      setError('Lütfen işaretli alanları kontrol edin.');
      return;
    }

    setSubmitting(true);
    try {
      if (isEdit) {
        await apiRequest(`/api/admin/venues/${id}`, { method: 'PUT', body: payload });
      } else {
        await apiRequest('/api/admin/venues', { method: 'POST', body: payload });
      }
      navigate('/yonetim/mekanlar');
    } catch (err) {
      if (err.fieldErrors) setFieldErrors(err.fieldErrors);
      setError(err.message || 'Mekan kaydedilemedi.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <div className="card empty-state">Mekan formu yükleniyor...</div>;
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/yonetim/mekanlar" className="form-hint" style={{ display: 'inline-block', marginBottom: 6 }}>
            ← Mekan listesine dön
          </Link>
          <h1 className="page-title">{isEdit ? 'Mekanı Düzenle' : 'Yeni Mekan Ekle'}</h1>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="stack" noValidate>
        <div className="profile-grid stack">
          <article className="card">
            <h2 className="section-title">Temel Bilgiler</h2>

            <div className="form-group">
              <label htmlFor="vf-name" className="form-label">
                Mekan Adı
              </label>
              <input
                id="vf-name"
                type="text"
                className={`form-input${fieldErrors.name ? ' has-error' : ''}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
              {fieldErrors.name && <p className="field-error">{fieldErrors.name}</p>}
            </div>

            <div className="form-group">
              <label htmlFor="vf-city" className="form-label">
                Şehir
              </label>
              <select
                id="vf-city"
                className="form-input"
                value={city}
                onChange={(e) => handleCityChange(e.target.value)}
                disabled={isEdit}
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {isEdit && <p className="form-hint">Mekan oluşturulduktan sonra şehir değiştirilemez.</p>}
              {fieldErrors.city && <p className="field-error">{fieldErrors.city}</p>}
            </div>

            <div className="form-group">
              <label htmlFor="vf-category" className="form-label">
                Kategori
              </label>
              <select
                id="vf-category"
                className="form-input"
                value={category}
                onChange={(e) => handleCategoryChange(e.target.value)}
              >
                {VENUE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              {fieldErrors.category && <p className="field-error">{fieldErrors.category}</p>}
            </div>

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="vf-duration" className="form-label">
                  Varsayılan Ziyaret Süresi (dk)
                </label>
                <input
                  id="vf-duration"
                  type="number"
                  min={15}
                  max={480}
                  step={15}
                  className={`form-input${fieldErrors.defaultVisitMinutes ? ' has-error' : ''}`}
                  value={defaultVisitMinutes}
                  onChange={(e) => setDefaultVisitMinutes(e.target.value)}
                />
                {fieldErrors.defaultVisitMinutes && (
                  <p className="field-error">{fieldErrors.defaultVisitMinutes}</p>
                )}
              </div>

              <div className="form-group">
                <label htmlFor="vf-price" className="form-label">
                  Giriş Ücreti (Tam Bilet TL)
                </label>
                <input
                  id="vf-price"
                  type="number"
                  min={0}
                  max={10000}
                  step="0.01"
                  className={`form-input${fieldErrors.ticketPriceTl ? ' has-error' : ''}`}
                  value={ticketPriceTl}
                  onChange={(e) => setTicketPriceTl(e.target.value)}
                />
                {fieldErrors.ticketPriceTl && (
                  <p className="field-error">{fieldErrors.ticketPriceTl}</p>
                )}
              </div>
            </div>

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="vf-season-start" className="form-label">
                  Mevsim Başlangıcı (GG.AA)
                </label>
                <input
                  id="vf-season-start"
                  type="text"
                  placeholder="01.05"
                  className="form-input"
                  value={seasonStart}
                  onChange={(e) => setSeasonStart(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="vf-season-end" className="form-label">
                  Mevsim Bitişi (GG.AA)
                </label>
                <input
                  id="vf-season-end"
                  type="text"
                  placeholder="31.10"
                  className="form-input"
                  value={seasonEnd}
                  onChange={(e) => setSeasonEnd(e.target.value)}
                />
              </div>
            </div>
            {fieldErrors.season && <p className="field-error">{fieldErrors.season}</p>}

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="vf-sp-start" className="form-label">
                  Özel Saat Başlangıç (SS:DD)
                </label>
                <input
                  id="vf-sp-start"
                  type="text"
                  placeholder="05:00"
                  className="form-input"
                  value={specialTimeStart}
                  onChange={(e) => setSpecialTimeStart(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="vf-sp-end" className="form-label">
                  Özel Saat Bitiş (SS:DD)
                </label>
                <input
                  id="vf-sp-end"
                  type="text"
                  placeholder="08:00"
                  className="form-input"
                  value={specialTimeEnd}
                  onChange={(e) => setSpecialTimeEnd(e.target.value)}
                />
              </div>
            </div>
            {fieldErrors.specialTime && <p className="field-error">{fieldErrors.specialTime}</p>}

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor="vf-desc" className="form-label">
                Açıklama
              </label>
              <textarea
                id="vf-desc"
                rows={3}
                className="form-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              {fieldErrors.description && <p className="field-error">{fieldErrors.description}</p>}
            </div>
          </article>

          <article className="card stack">
            <h2 className="section-title">Haritadan Konum Seçimi</h2>
            <VenueMap
              latitude={latitude}
              longitude={longitude}
              label={name || 'Yeni mekan'}
              selectable
              onSelectLocation={({ latitude: lat, longitude: lng }) => {
                setLatitude(lat);
                setLongitude(lng);
              }}
              height={320}
            />

            <div className="filter-grid">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="vf-lat" className="form-label">
                  Enlem (35.0 – 43.0)
                </label>
                <input
                  id="vf-lat"
                  type="number"
                  step="0.0001"
                  className={`form-input${fieldErrors.latitude ? ' has-error' : ''}`}
                  value={latitude}
                  onChange={(e) => setLatitude(e.target.value)}
                />
                {fieldErrors.latitude && <p className="field-error">{fieldErrors.latitude}</p>}
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="vf-lng" className="form-label">
                  Boylam (25.0 – 45.0)
                </label>
                <input
                  id="vf-lng"
                  type="number"
                  step="0.0001"
                  className={`form-input${fieldErrors.longitude ? ' has-error' : ''}`}
                  value={longitude}
                  onChange={(e) => setLongitude(e.target.value)}
                />
                {fieldErrors.longitude && <p className="field-error">{fieldErrors.longitude}</p>}
              </div>
            </div>
          </article>
        </div>

        {/* 7 Günlük Açılış Saatleri */}
        <article className="card">
          <h2 className="section-title">Haftalık Açılış Saatleri</h2>
          {fieldErrors.openingHours && (
            <p className="field-error" style={{ marginBottom: 10 }}>
              {fieldErrors.openingHours}
            </p>
          )}
          <div className="stack" style={{ gap: 10 }}>
            {DAY_KEYS.map((dayKey) => {
              const entry = openingHours[dayKey];
              return (
                <div key={dayKey} className="hours-row">
                  <strong style={{ minWidth: 100 }}>{DAY_LABELS_TR[dayKey]}</strong>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={entry.closed}
                      onChange={(e) =>
                        updateDayHour(dayKey, {
                          closed: e.target.checked,
                          is24Hours: false,
                        })
                      }
                    />
                    <span>Kapalı</span>
                  </label>
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      disabled={entry.closed}
                      checked={entry.is24Hours}
                      onChange={(e) =>
                        updateDayHour(dayKey, {
                          is24Hours: e.target.checked,
                          open: e.target.checked ? '00:00' : '09:00',
                          close: e.target.checked ? '23:59' : '18:00',
                        })
                      }
                    />
                    <span>24 saat açık</span>
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    style={{ maxWidth: 110 }}
                    disabled={entry.closed || entry.is24Hours}
                    value={entry.open}
                    onChange={(e) => updateDayHour(dayKey, { open: e.target.value })}
                    placeholder="09:00"
                    aria-label={`${DAY_LABELS_TR[dayKey]} açılış`}
                  />
                  <span>–</span>
                  <input
                    type="text"
                    className="form-input"
                    style={{ maxWidth: 110 }}
                    disabled={entry.closed || entry.is24Hours}
                    value={entry.close}
                    onChange={(e) => updateDayHour(dayKey, { close: e.target.value })}
                    placeholder="18:00"
                    aria-label={`${DAY_LABELS_TR[dayKey]} kapanış`}
                  />
                </div>
              );
            })}
          </div>
        </article>

        <div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Kaydediliyor...' : isEdit ? 'Değişiklikleri Kaydet' : 'Mekanı Kaydet'}
          </button>
        </div>
      </form>
    </section>
  );
}
