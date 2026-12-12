import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BUSINESS_RULES, TRANSPORT_MODES } from '@gezirota/shared/businessRules';
import { formatCurrency, formatDate, formatDurationMinutes } from '@gezirota/shared/locale';
import { DAY_KEYS, DAY_LABELS_TR, minutesToTime } from '@gezirota/shared/venueValidation';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import TripTabs from '../components/TripTabs.jsx';

const MODE_LABELS = {
  walking: 'Yürüyerek',
  driving: 'Araçla',
  cycling: 'Bisikletle',
  transit: 'Toplu taşıma',
};

const STATUS_LABELS = {
  draft: 'Taslak',
  planned: 'Planlandı',
  in_progress: 'Devam Ediyor',
  completed: 'Tamamlandı',
  cancelled: 'İptal Edildi',
};

const TIME_OPTIONS = (() => {
  const opts = [];
  for (let m = 0; m <= BUSINESS_RULES.BR02_LATEST_END_MINUTES; m += 15) {
    opts.push(minutesToTime(m));
  }
  return opts;
})();

const DURATION_OPTIONS = (() => {
  const opts = [];
  for (let d = 15; d <= 480; d += 15) opts.push(d);
  return opts;
})();

export default function TripPlanPage() {
  const { tripId } = useParams();
  const { features } = useAuth();

  const [planData, setPlanData] = useState(null);
  const [activeDayIndex, setActiveDayIndex] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  // Tek gün saat aralığı formu (FR-17 h)
  const [dayStartDraft, setDayStartDraft] = useState('09:00');
  const [dayEndDraft, setDayEndDraft] = useState('20:00');

  const loadPlan = useCallback(async () => {
    try {
      const res = await apiRequest(`/api/trips/${tripId}/plan`);
      setPlanData(res);
      const currentDay = res.days.find((d) => d.dayIndex === activeDayIndex) || res.days[0];
      if (currentDay) {
        setActiveDayIndex(currentDay.dayIndex);
        setDayStartDraft(currentDay.startTime);
        setDayEndDraft(currentDay.endTime);
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Plan yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, [activeDayIndex, tripId]);

  useEffect(() => {
    loadPlan();
  }, [loadPlan]);

  useEffect(() => {
    const day = planData?.days?.find((d) => d.dayIndex === activeDayIndex);
    if (day) {
      setDayStartDraft(day.startTime);
      setDayEndDraft(day.endTime);
    }
  }, [activeDayIndex, planData]);

  async function runPlanEdit(action) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/plan/edit`, {
        method: 'POST',
        body: action,
      });
      setPlanData(updated);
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
      setPlanData(res);
      setFeedback({ type: 'success', text: 'Rota oluşturuldu.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(confirmUnplaced = false) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const res = await apiRequest(`/api/trips/${tripId}/approve`, {
        method: 'POST',
        body: { confirmUnplaced },
      });
      if (res.requiresConfirmation) {
        setBusy(false);
        if (window.confirm(res.message)) {
          await handleApprove(true);
        }
        return;
      }
      setPlanData(res);
      setFeedback({ type: 'success', text: 'Plan onaylandı.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleLifecycleAction(endpoint, confirmMsg = null) {
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const res = await apiRequest(`/api/trips/${tripId}/${endpoint}`, { method: 'POST' });
      setPlanData(res);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !planData) {
    return <div className="card empty-state">Gezi planı yükleniyor...</div>;
  }

  const { trip, isOwner, people, days, unplacedItems, summary } = planData;
  const activeDay = days.find((d) => d.dayIndex === activeDayIndex) || days[0];
  const canEditTrip = isOwner && (trip.status === 'draft' || trip.status === 'in_progress');

  const visitEventsInDay = (activeDay?.events || []).filter((e) => e.eventType === 'visit');

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <div className="chip-group" style={{ marginTop: 6, marginBottom: 4 }}>
            <span className="pill">{STATUS_LABELS[trip.status] || trip.status}</span>
            <span className="pill">{trip.city}</span>
            <span className="pill">
              {formatDate(trip.startDate)} – {formatDate(trip.endDate)}
            </span>
          </div>
          <h1 className="page-title">{trip.name}</h1>
        </div>

        {/* FR-04.4: Gezi Üyesine düzenleme, onay, iptal düğmeleri gösterilmez */}
        {isOwner && (
          <div className="admin-venue-actions">
            {trip.status === 'draft' && (
              <>
                <Link to={`/gezilerim/${tripId}/duzenle`} className="btn btn-secondary">
                  Bilgileri Düzenle
                </Link>
                <Link to={`/gezilerim/${tripId}/mekanlar`} className="btn btn-secondary">
                  Mekan Seçimi
                </Link>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => handleGenerateRoute(false)}
                >
                  Rotayı oluştur
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => handleApprove(false)}
                >
                  Planı onayla
                </button>
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() =>
                    handleLifecycleAction('cancel', 'Geziyi iptal etmek istediğinize emin misiniz?')
                  }
                >
                  Geziyi iptal et
                </button>
              </>
            )}

            {trip.status === 'planned' && (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => handleLifecycleAction('reopen')}
                >
                  Düzenlemeye aç
                </button>
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() =>
                    handleLifecycleAction('cancel', 'Geziyi iptal etmek istediğinize emin misiniz?')
                  }
                >
                  Geziyi iptal et
                </button>
              </>
            )}

            {trip.status === 'in_progress' && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() =>
                  handleLifecycleAction(
                    'finish',
                    'Geziyi bitirip Tamamlandı durumuna almak istediğinize emin misiniz?',
                  )
                }
              >
                Geziyi bitir
              </button>
            )}
          </div>
        )}
      </div>

      <TripTabs tripId={tripId} status={trip.status} />

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      {/* FR-16.5 & FR-30: Genel Özet ve Bütçe */}
      <article className="card">
        <div className="filter-grid">
          <div>
            <div className="form-hint">Toplam Ziyaret</div>
            <strong>{summary.totalVisits}</strong>
          </div>
          <div>
            <div className="form-hint">Yerleştirilemeyen Mekan</div>
            <strong>{summary.unplacedCount}</strong>
          </div>
          <div>
            <div className="form-hint">Toplam Tahmini Maliyet</div>
            <strong>{formatCurrency(summary.budget.totalCostTl)}</strong>
          </div>
          {summary.budget.myShareTl !== null && (
            <div>
              <div className="form-hint">Sizin Payınız</div>
              <strong>{formatCurrency(summary.budget.myShareTl)}</strong>
            </div>
          )}
        </div>

        <p className="form-hint" style={{ marginTop: 10, marginBottom: 0 }}>
          {summary.budget.disclaimer}
        </p>

        {isOwner && summary.budget.budgetWarning && (
          <div className="alert alert-error" style={{ marginTop: 12, marginBottom: 0 }}>
            {summary.budget.budgetWarning}
          </div>
        )}

        {isOwner && summary.budget.personShares && (
          <div className="chip-group" style={{ marginTop: 12 }}>
            {summary.budget.personShares.map((p, idx) => (
              <span key={idx} className="pill">
                {p.label}: {formatCurrency(p.totalTl)}
              </span>
            ))}
          </div>
        )}
      </article>

      {/* Gün Sekmeleri (FR-16.1) */}
      <div className="tabs" role="tablist" style={{ overflowX: 'auto' }}>
        {days.map((d) => {
          const weekdayIdx = new Date(`${d.date}T12:00:00Z`).getUTCDay();
          const dayKey = weekdayIdx === 0 ? 'sun' : DAY_KEYS[weekdayIdx - 1];
          return (
            <button
              key={d.dayIndex}
              type="button"
              role="tab"
              aria-selected={d.dayIndex === activeDay.dayIndex}
              className={`tab-btn${d.dayIndex === activeDay.dayIndex ? ' active' : ''}`}
              onClick={() => setActiveDayIndex(d.dayIndex)}
              style={{ whiteSpace: 'nowrap' }}
            >
              {d.dayIndex}. Gün ({formatDate(d.date)} · {DAY_LABELS_TR[dayKey]})
            </button>
          );
        })}
      </div>

      {/* Gün Uygunluk Göstergesi (FR-16.3) */}
      {activeDay && (
        <article className="card stack">
          <div className="venue-card-top">
            <div className="chip-group">
              <span className="pill">Doluluk: %{activeDay.occupancyPercent}</span>
              <span className="pill">Ziyaret: {activeDay.visitCount}</span>
              <span className="pill">
                Geçiş: {formatDurationMinutes(activeDay.totalTransitionMinutes)}
              </span>
              <span className="pill">Maliyet: {formatCurrency(activeDay.estimatedCostTl)}</span>
              {activeDay.averageTransitionCount > 0 && (
                <span className="pill pill-pending">
                  Ortalama geçiş: {activeDay.averageTransitionCount}
                </span>
              )}
            </div>
            <span className={`pill ${activeDay.isValid ? 'pill-accepted' : 'pill-rejected'}`}>
              {activeDay.isValid ? 'Uygun' : 'Uygun değil'}
            </span>
          </div>

          {/* FR-18.1 Çözüm Düğmeleri */}
          {!activeDay.isValid && activeDay.issues.length > 0 && (
            <div className="alert alert-error stack" style={{ marginBottom: 0 }}>
              {activeDay.resolutions?.length > 0
                ? activeDay.resolutions.map((res, idx) => (
                    <div key={idx} className="stack" style={{ gap: 8 }}>
                      <strong>{res.issueMessage}</strong>
                      {canEditTrip && (
                        <div className="admin-venue-actions">
                          {res.moveToDays.map((target) => (
                            <button
                              key={target.dayIndex}
                              type="button"
                              className="btn btn-secondary"
                              disabled={busy}
                              onClick={() =>
                                runPlanEdit({
                                  type: 'move_day',
                                  fromDayIndex: activeDay.dayIndex,
                                  visitIndex: res.visitPosition,
                                  toDayIndex: target.dayIndex,
                                })
                              }
                            >
                              {target.dayIndex}. güne taşı
                            </button>
                          ))}
                          {res.shortenToMinutes && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={busy}
                              onClick={() =>
                                runPlanEdit({
                                  type: 'set_duration',
                                  dayIndex: activeDay.dayIndex,
                                  visitIndex: res.visitPosition,
                                  durationMinutes: res.shortenToMinutes,
                                })
                              }
                            >
                              Süreyi {formatDurationMinutes(res.shortenToMinutes)} yap
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-danger-outline"
                            disabled={busy}
                            onClick={() =>
                              runPlanEdit({
                                type: 'remove_visit',
                                dayIndex: activeDay.dayIndex,
                                visitIndex: res.visitPosition,
                              })
                            }
                          >
                            Plandan çıkar
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                : activeDay.issues.map((iss, idx) => <div key={idx}>{iss.message}</div>)}
            </div>
          )}

          {/* Uyarılar (onayı engellemez) */}
          {activeDay.warnings?.length > 0 && (
            <div className="alert alert-info" style={{ marginBottom: 0 }}>
              {activeDay.warnings.map((w, idx) => (
                <div key={idx}>{w.message}</div>
              ))}
            </div>
          )}

          {/* FR-17 g & h: Öğle molası ve tek gün saat aralığı kontrolleri */}
          {canEditTrip && (
            <div className="hours-row" style={{ paddingTop: 4 }}>
              <select
                aria-label="Gün başlangıç saati"
                className="form-input"
                style={{ maxWidth: 110 }}
                value={dayStartDraft}
                onChange={(e) => setDayStartDraft(e.target.value)}
              >
                {TIME_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <span>–</span>
              <select
                aria-label="Gün bitiş saati"
                className="form-input"
                style={{ maxWidth: 110 }}
                value={dayEndDraft}
                onChange={(e) => setDayEndDraft(e.target.value)}
              >
                {TIME_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  runPlanEdit({
                    type: 'set_day_window',
                    dayIndex: activeDay.dayIndex,
                    startTime: dayStartDraft,
                    endTime: dayEndDraft,
                  })
                }
              >
                Gün Aralığını Güncelle
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  runPlanEdit({
                    type: 'set_lunch',
                    dayIndex: activeDay.dayIndex,
                    enabled: activeDay.lunchEnabled === false ? true : false,
                    durationMinutes: activeDay.lunchDurationMinutes || 60,
                  })
                }
              >
                {activeDay.lunchEnabled === false ? 'Öğle Molası Ekle' : 'Öğle Molasını Kaldır'}
              </button>
            </div>
          )}

          {/* Etkinlik Çizelgesi */}
          {activeDay.events.length === 0 ? (
            <div className="empty-state">Bu gün için henüz ziyaret yerleştirilmedi.</div>
          ) : (
            <div className="stack">
              {activeDay.events.map((ev, evIdx) => {
                if (ev.eventType === 'visit') {
                  const visitIdx = visitEventsInDay.findIndex(
                    (v) => v.eventOrder === ev.eventOrder,
                  );
                  const lockedStarted = trip.status === 'in_progress' && ev.visitStatus !== 'pending';
                  return (
                    <div key={evIdx} className="review-item">
                      <div className="venue-card-top">
                        <strong>
                          {ev.startTime}–{ev.endTime} · Ziyaret: {ev.venueName}
                        </strong>
                        <span className="pill">
                          {formatDurationMinutes(ev.visitMinutes)} ·{' '}
                          {ev.totalTicketCostTl === 0
                            ? 'Ücretsiz'
                            : formatCurrency(ev.totalTicketCostTl)}
                        </span>
                      </div>

                      {ev.venueStatus === 'passive' && (
                        <p className="field-error" style={{ marginTop: 6 }}>
                          Bu mekan artık aktif değil
                        </p>
                      )}

                      {canEditTrip && !lockedStarted && (
                        <div className="admin-venue-actions" style={{ marginTop: 10 }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={busy || visitIdx <= 0}
                            onClick={() =>
                              runPlanEdit({
                                type: 'reorder',
                                dayIndex: activeDay.dayIndex,
                                fromIndex: visitIdx,
                                toIndex: visitIdx - 1,
                              })
                            }
                          >
                            ↑ Yukarı
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={busy || visitIdx >= visitEventsInDay.length - 1}
                            onClick={() =>
                              runPlanEdit({
                                type: 'reorder',
                                dayIndex: activeDay.dayIndex,
                                fromIndex: visitIdx,
                                toIndex: visitIdx + 1,
                              })
                            }
                          >
                            ↓ Aşağı
                          </button>

                          <select
                            aria-label={`${ev.venueName} ziyaret süresi`}
                            className="form-input"
                            style={{ maxWidth: 140 }}
                            disabled={busy}
                            value={ev.visitMinutes}
                            onChange={(e) =>
                              runPlanEdit({
                                type: 'set_duration',
                                dayIndex: activeDay.dayIndex,
                                visitIndex: visitIdx,
                                durationMinutes: Number(e.target.value),
                              })
                            }
                          >
                            {DURATION_OPTIONS.map((d) => (
                              <option key={d} value={d}>
                                {formatDurationMinutes(d)}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            className="btn btn-danger-outline"
                            disabled={busy}
                            onClick={() =>
                              runPlanEdit({
                                type: 'remove_visit',
                                dayIndex: activeDay.dayIndex,
                                visitIndex: visitIdx,
                              })
                            }
                          >
                            Çıkar
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }

                if (ev.eventType === 'transition') {
                  return (
                    <div
                      key={evIdx}
                      className="review-item"
                      style={{ background: 'var(--surface-muted)' }}
                    >
                      <div className="venue-card-top">
                        <span>
                          {ev.startTime}–{ev.endTime} · Geçiş ({MODE_LABELS[ev.transportMode]},{' '}
                          {ev.distanceKm} km):{' '}
                          <strong>
                            {ev.isApproximate ? '≈ ' : ''}
                            {ev.parkingMinutes > 0
                              ? `${ev.durationMinutes - ev.parkingMinutes} dk + ${ev.parkingMinutes} dk park`
                              : `${ev.durationMinutes} dk`}
                          </strong>
                        </span>

                        {canEditTrip && (
                          <select
                            aria-label="Geçiş ulaşım türü"
                            className="form-input"
                            style={{ maxWidth: 160 }}
                            disabled={busy}
                            value={ev.transportMode}
                            onChange={(e) =>
                              runPlanEdit({
                                type: 'set_transition_mode',
                                dayIndex: activeDay.dayIndex,
                                toVenueId: ev.venueId,
                                transportMode: e.target.value,
                              })
                            }
                          >
                            <option value={TRANSPORT_MODES.WALKING}>Yürüyerek</option>
                            <option value={TRANSPORT_MODES.DRIVING}>Araçla</option>
                            <option value={TRANSPORT_MODES.CYCLING}>Bisikletle</option>
                            {features.transit && (
                              <option value={TRANSPORT_MODES.TRANSIT}>Toplu taşıma</option>
                            )}
                          </select>
                        )}
                      </div>
                      {ev.explanation && <p className="form-hint">{ev.explanation}</p>}
                      {ev.longWalkSuggestion && canEditTrip && (
                        <div className="venue-card-top" style={{ marginTop: 6 }}>
                          <span className="form-hint">
                            Bu geçiş yürüyerek {ev.longWalkSuggestion.walkingMinutes} dk.
                            {ev.longWalkSuggestion.drivingMinutes !== null &&
                              ` Araçla ${ev.longWalkSuggestion.drivingMinutes} dk (park dahil).`}
                          </span>
                          {ev.longWalkSuggestion.drivingMinutes !== null && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={busy}
                              onClick={() =>
                                runPlanEdit({
                                  type: 'set_transition_mode',
                                  dayIndex: activeDay.dayIndex,
                                  toVenueId: ev.venueId,
                                  transportMode: TRANSPORT_MODES.DRIVING,
                                })
                              }
                            >
                              Araçla git
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                }

                if (ev.eventType === 'lunch') {
                  return (
                    <div key={evIdx} className="review-item" style={{ background: 'var(--warning-soft)' }}>
                      <div className="venue-card-top">
                        <strong>
                          {ev.startTime}–{ev.endTime} · Öğle Molası
                        </strong>
                        {canEditTrip && (
                          <select
                            aria-label="Öğle molası süresi"
                            className="form-input"
                            style={{ maxWidth: 130 }}
                            disabled={busy}
                            value={ev.durationMinutes}
                            onChange={(e) =>
                              runPlanEdit({
                                type: 'set_lunch',
                                dayIndex: activeDay.dayIndex,
                                enabled: true,
                                durationMinutes: Number(e.target.value),
                              })
                            }
                          >
                            {[30, 45, 60, 75, 90].map((m) => (
                              <option key={m} value={m}>
                                {m} dk
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                  );
                }

                // Bekleme (wait)
                return (
                  <div key={evIdx} className="review-item">
                    <span>
                      {ev.startTime}–{ev.endTime} · Bekleme ({formatDurationMinutes(ev.durationMinutes)})
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </article>
      )}

      {/* Yerleştirilemeyen Mekanlar (FR-15.5 & FR-17 d) */}
      {unplacedItems.length > 0 && (
        <article className="card">
          <h2 className="section-title">Yerleştirilemeyen Mekanlar ({unplacedItems.length})</h2>
          <div className="stack">
            {unplacedItems.map((item) => (
              <div key={item.venueId} className="review-item">
                <div className="venue-card-top">
                  <div>
                    <strong>{item.venue.name}</strong>
                    <div className="form-hint">
                      {item.unplacedReason || 'Henüz bir güne yerleştirilmedi'}
                    </div>
                  </div>
                  {canEditTrip && activeDay && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        runPlanEdit({
                          type: 'add_venue_to_day',
                          dayIndex: activeDay.dayIndex,
                          venueId: item.venueId,
                        })
                      }
                    >
                      {activeDay.dayIndex}. Güne Ekle
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </article>
      )}
    </section>
  );
}
