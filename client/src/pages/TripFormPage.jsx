import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AGE_GROUPS,
  BUSINESS_RULES,
  CITIES,
  TRANSPORT_MODES,
} from '@gezirota/shared/businessRules';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { validateTripInput } from '@gezirota/shared/tripValidation';
import { minutesToTime } from '@gezirota/shared/venueValidation';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

function buildTimeOptions() {
  const opts = [];
  for (let m = 0; m <= BUSINESS_RULES.BR02_LATEST_END_MINUTES; m += 15) {
    opts.push(minutesToTime(m));
  }
  return opts;
}

const TIME_OPTIONS = buildTimeOptions();

export default function TripFormPage() {
  const { tripId } = useParams();
  const isEdit = Boolean(tripId);
  const navigate = useNavigate();
  const { features } = useAuth();

  const todayIso = toIstanbulDateKey(new Date());

  const [name, setName] = useState('');
  const [city, setCity] = useState(CITIES[0]);
  const [startDate, setStartDate] = useState(todayIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [dailyStartTime, setDailyStartTime] = useState(BUSINESS_RULES.BR02_DEFAULT_START_TIME);
  const [dailyEndTime, setDailyEndTime] = useState(BUSINESS_RULES.BR02_DEFAULT_END_TIME);
  const [transportMode, setTransportMode] = useState(TRANSPORT_MODES.WALKING);
  const [ownerAgeGroup, setOwnerAgeGroup] = useState('18-64');
  const [ownerIsStudent, setOwnerIsStudent] = useState(false);
  const [guests, setGuests] = useState([]);
  const [budgetTl, setBudgetTl] = useState('');

  const [loading, setLoading] = useState(isEdit);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  useEffect(() => {
    if (!isEdit) return undefined;
    let mounted = true;
    apiRequest(`/api/trips/${tripId}/plan`)
      .then((res) => {
        if (!mounted || !res.trip) return;
        const t = res.trip;
        setName(t.name);
        setCity(t.city);
        setStartDate(t.startDate);
        setEndDate(t.endDate);
        setDailyStartTime(t.dailyStartTime);
        setDailyEndTime(t.dailyEndTime);
        setTransportMode(t.transportMode);
        setOwnerAgeGroup(t.ownerAgeGroup || '18-64');
        setOwnerIsStudent(Boolean(t.ownerIsStudent));
        setBudgetTl(t.budgetTl !== null && t.budgetTl !== undefined ? String(t.budgetTl) : '');
        const guestRows = (res.people || [])
          .filter((p) => p.role === 'guest')
          .map((g) => ({
            label: g.label,
            ageGroup: g.ageGroup,
            isStudent: Boolean(g.isStudent),
          }));
        setGuests(guestRows);
      })
      .catch((err) => {
        if (mounted) setError(err.message || 'Gezi bilgileri yüklenemedi.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [isEdit, tripId]);

  function addGuest() {
    if (1 + guests.length >= BUSINESS_RULES.BR13_MAX_PEOPLE) return;
    setGuests((prev) => [...prev, { label: '', ageGroup: '18-64', isStudent: false }]);
  }

  function updateGuest(idx, patch) {
    setGuests((prev) => prev.map((g, i) => (i === idx ? { ...g, ...patch } : g)));
  }

  function removeGuest(idx) {
    setGuests((prev) => prev.filter((_, i) => i !== idx));
  }

  async function submitPayload(extra = {}) {
    const payload = {
      name,
      city,
      startDate,
      endDate,
      dailyStartTime,
      dailyEndTime,
      transportMode,
      ownerAgeGroup,
      ownerIsStudent,
      guests,
      budgetTl: budgetTl === '' ? null : Number(budgetTl),
      ...extra,
    };

    const validation = validateTripInput(payload, {
      todayIso,
      isUpdate: isEdit,
      transitEnabled: features.transit,
    });

    if (!validation.valid) {
      setFieldErrors(validation.fieldErrors);
      setError('Lütfen işaretli alanları kontrol edin.');
      return;
    }

    setSubmitting(true);
    setError('');
    setFieldErrors({});
    try {
      if (isEdit) {
        const res = await apiRequest(`/api/trips/${tripId}`, {
          method: 'PATCH',
          body: payload,
        });
        if (res.requiresConfirmation) {
          setSubmitting(false);
          if (window.confirm(res.message)) {
            await submitPayload({ confirmDateShorten: true });
          }
          return;
        }
        navigate(`/gezilerim/${tripId}/plan`);
      } else {
        const res = await apiRequest('/api/trips', {
          method: 'POST',
          body: payload,
        });
        navigate(`/gezilerim/${res.trip.id}/mekanlar`);
      }
    } catch (err) {
      if (err.fieldErrors) setFieldErrors(err.fieldErrors);
      setError(err.message || 'Gezi kaydedilemedi.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    submitPayload();
  }

  if (loading) {
    return <div className="card empty-state">Gezi formu yükleniyor...</div>;
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to={isEdit ? `/gezilerim/${tripId}/plan` : '/gezilerim'} className="form-hint">
            ← Geri dön
          </Link>
          <h1 className="page-title">{isEdit ? 'Gezi Bilgilerini Düzenle' : 'Yeni Gezi Oluştur'}</h1>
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
            <h2 className="section-title">Temel Gezi Bilgileri</h2>

            <div className="form-group">
              <label htmlFor="tf-name" className="form-label">
                Gezi Adı
              </label>
              <input
                id="tf-name"
                type="text"
                className={`form-input${fieldErrors.name ? ' has-error' : ''}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Örn. Bahar Antalya Tatili"
                required
              />
              {fieldErrors.name && <p className="field-error">{fieldErrors.name}</p>}
            </div>

            <div className="form-group">
              <label htmlFor="tf-city" className="form-label">
                Şehir
              </label>
              <select
                id="tf-city"
                className="form-input"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                disabled={isEdit}
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {isEdit && <p className="form-hint">Gezi oluşturulduktan sonra şehir değiştirilemez.</p>}
            </div>

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="tf-start" className="form-label">
                  Başlangıç Tarihi
                </label>
                <input
                  id="tf-start"
                  type="date"
                  className={`form-input${fieldErrors.startDate ? ' has-error' : ''}`}
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
                {fieldErrors.startDate && <p className="field-error">{fieldErrors.startDate}</p>}
              </div>

              <div className="form-group">
                <label htmlFor="tf-end" className="form-label">
                  Bitiş Tarihi (1–7 gün)
                </label>
                <input
                  id="tf-end"
                  type="date"
                  className={`form-input${fieldErrors.endDate ? ' has-error' : ''}`}
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
                {fieldErrors.endDate && <p className="field-error">{fieldErrors.endDate}</p>}
              </div>
            </div>

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="tf-win-start" className="form-label">
                  Günlük Başlangıç (4–14 sa)
                </label>
                <select
                  id="tf-win-start"
                  className="form-input"
                  value={dailyStartTime}
                  onChange={(e) => setDailyStartTime(e.target.value)}
                >
                  {TIME_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="tf-win-end" className="form-label">
                  Günlük Bitiş (en geç 23:45)
                </label>
                <select
                  id="tf-win-end"
                  className="form-input"
                  value={dailyEndTime}
                  onChange={(e) => setDailyEndTime(e.target.value)}
                >
                  {TIME_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {fieldErrors.dailyTimeWindow && (
              <p className="field-error" style={{ marginBottom: 12 }}>
                {fieldErrors.dailyTimeWindow}
              </p>
            )}

            <div className="filter-grid">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="tf-mode" className="form-label">
                  Ulaşım Türü
                </label>
                <select
                  id="tf-mode"
                  className="form-input"
                  value={transportMode}
                  onChange={(e) => setTransportMode(e.target.value)}
                >
                  <option value={TRANSPORT_MODES.WALKING}>Yürüyerek</option>
                  <option value={TRANSPORT_MODES.DRIVING}>Araçla</option>
                  <option value={TRANSPORT_MODES.CYCLING}>Bisikletle</option>
                  {features.transit && <option value={TRANSPORT_MODES.TRANSIT}>Toplu taşıma</option>}
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="tf-budget" className="form-label">
                  Bütçe (TL – İsteğe Bağlı)
                </label>
                <input
                  id="tf-budget"
                  type="number"
                  min={0}
                  max={100000}
                  step="0.01"
                  className={`form-input${fieldErrors.budgetTl ? ' has-error' : ''}`}
                  value={budgetTl}
                  onChange={(e) => setBudgetTl(e.target.value)}
                  placeholder="Boş bırakılabilir"
                />
                {fieldErrors.budgetTl && <p className="field-error">{fieldErrors.budgetTl}</p>}
              </div>
            </div>
          </article>

          <article className="card">
            <h2 className="section-title">Gezi Kişileri (En fazla 6 kişi)</h2>

            <div className="filter-grid">
              <div className="form-group">
                <label htmlFor="tf-owner-age" className="form-label">
                  Yaş Grubunuz
                </label>
                <select
                  id="tf-owner-age"
                  className="form-input"
                  value={ownerAgeGroup}
                  onChange={(e) => setOwnerAgeGroup(e.target.value)}
                >
                  {AGE_GROUPS.map((ag) => (
                    <option key={ag} value={ag}>
                      {ag}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group" style={{ justifyContent: 'flex-end' }}>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={ownerIsStudent}
                    onChange={(e) => setOwnerIsStudent(e.target.checked)}
                  />
                  <span>Öğrenciyim</span>
                </label>
              </div>
            </div>

            <div className="page-header" style={{ marginTop: 8, marginBottom: 10 }}>
              <strong style={{ fontSize: '0.95rem' }}>Hesapsız Kişiler ({guests.length})</strong>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={1 + guests.length >= BUSINESS_RULES.BR13_MAX_PEOPLE}
                onClick={addGuest}
              >
                + Kişi Ekle
              </button>
            </div>

            {fieldErrors.guests && (
              <p className="field-error" style={{ marginBottom: 10 }}>
                {fieldErrors.guests}
              </p>
            )}

            <div className="stack">
              {guests.map((g, idx) => (
                <div key={idx} className="review-item">
                  <div className="filter-grid">
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-hint" htmlFor={`guest-label-${idx}`}>
                        Etiket (örn. Kardeşim)
                      </label>
                      <input
                        id={`guest-label-${idx}`}
                        type="text"
                        className="form-input"
                        value={g.label}
                        onChange={(e) => updateGuest(idx, { label: e.target.value })}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label className="form-hint" htmlFor={`guest-age-${idx}`}>
                        Yaş Grubu
                      </label>
                      <select
                        id={`guest-age-${idx}`}
                        className="form-input"
                        value={g.ageGroup}
                        onChange={(e) => updateGuest(idx, { ageGroup: e.target.value })}
                      >
                        {AGE_GROUPS.map((ag) => (
                          <option key={ag} value={ag}>
                            {ag}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="venue-card-top" style={{ marginTop: 8 }}>
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        checked={g.isStudent}
                        onChange={(e) => updateGuest(idx, { isStudent: e.target.checked })}
                      />
                      <span>Öğrenci</span>
                    </label>
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      onClick={() => removeGuest(idx)}
                    >
                      Çıkar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </article>
        </div>

        <div>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? 'Kaydediliyor...'
              : isEdit
                ? 'Değişiklikleri Kaydet'
                : 'Geziyi Oluştur ve Mekan Seç'}
          </button>
        </div>
      </form>
    </section>
  );
}
