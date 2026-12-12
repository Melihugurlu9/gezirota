import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BUSINESS_RULES } from '@gezirota/shared/businessRules';
import { formatDate, formatDurationMinutes } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';
import TripTabs from '../components/TripTabs.jsx';

const VISIT_STATUS_LABELS = {
  pending: 'Bekliyor',
  checked_in: 'Buradayım',
  visited: 'Ziyaret Edildi',
  skipped: 'Atlandı',
};

export default function TripTodayPage() {
  const { tripId } = useParams();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [earlyFinishPrompt, setEarlyFinishPrompt] = useState(null);
  const [locationSharing, setLocationSharing] = useState(false);
  const [proximityPrompt, setProximityPrompt] = useState(null);

  const loadToday = useCallback(async () => {
    try {
      const [todayRes, locRes] = await Promise.all([
        apiRequest(`/api/trips/${tripId}/today`),
        apiRequest(`/api/trips/${tripId}/locations`).catch(() => ({ mySharingEnabled: false })),
      ]);
      setData(todayRes);
      setLocationSharing(Boolean(locRes.mySharingEnabled));
      setError('');
    } catch (err) {
      setError(err.message || 'Bugün ekranı yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    loadToday();
  }, [loadToday]);

  async function sendTrackingAction(payload) {
    const idempotencyKey =
      payload.idempotencyKey || `${payload.action}:${payload.eventId || 'none'}:${Date.now()}`;
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest(`/api/trips/${tripId}/tracking`, {
        method: 'POST',
        body: { ...payload, idempotencyKey },
      });

      if (res.requiresConfirmation) {
        setBusy(false);
        if (window.confirm(res.message)) {
          await sendTrackingAction({ ...payload, confirmPreviousDeparture: true, idempotencyKey: `${idempotencyKey}:c` });
        }
        return;
      }

      if (res.requiresSkipChoice) {
        setBusy(false);
        const skipAll = window.confirm(
          `${res.message}\n\n"Tamam" = Atla, "İptal" = Günün sonuna taşı`,
        );
        await sendTrackingAction({
          ...payload,
          skipAction: skipAll ? 'skip' : 'move_end',
          idempotencyKey: `${idempotencyKey}:s`,
        });
        return;
      }

      setData(res);
      if (res.earlyFinishPrompt) {
        setEarlyFinishPrompt(res.earlyFinishPrompt);
      } else {
        setEarlyFinishPrompt(null);
      }
    } catch (err) {
      setError(
        err.status === 0
          ? 'İşleminiz kaydedilemedi, tekrar deneyin.'
          : err.message || 'İşlem başarısız.',
      );
    } finally {
      setBusy(false);
    }
  }

  // FR-42 & FR-35: Konum paylaşımı açma ve 60 sn aralıkla gönderim + 150 m varış sorusu
  async function toggleLocationSharing() {
    if (locationSharing) {
      await apiRequest(`/api/trips/${tripId}/locations`, {
        method: 'PUT',
        body: { isSharing: false },
      });
      setLocationSharing(false);
      return;
    }

    const approved = window.confirm(
      'Konumunuz bu gezinin üyeleriyle, gezi bitene kadar ya da siz kapatana kadar paylaşılacak. Konum geçmişi saklanmaz.',
    );
    if (!approved) return;

    if (!navigator.geolocation) {
      setError('Tarayıcınız konum özelliğini desteklemiyor.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { latitude, longitude, accuracy } = pos.coords;
          await apiRequest(`/api/trips/${tripId}/locations`, {
            method: 'PUT',
            body: { isSharing: true, latitude, longitude, accuracy, measuredAt: new Date().toISOString() },
          });
          setLocationSharing(true);

          if (data?.isOwner) {
            const prox = await apiRequest(`/api/trips/${tripId}/proximity-check`, {
              method: 'POST',
              body: { latitude, longitude },
            });
            if (prox.askArrival) {
              setProximityPrompt(prox);
            }
          }
        } catch (err) {
          setError(err.message);
        }
      },
      () => {
        setError('Konum izni verilmediği için paylaşım açılamadı.');
      },
    );
  }

  useEffect(() => {
    if (!locationSharing || !navigator.geolocation) return undefined;
    const interval = setInterval(() => {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          try {
            await apiRequest(`/api/trips/${tripId}/locations`, {
              method: 'PUT',
              body: {
                isSharing: true,
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracy: pos.coords.accuracy,
                measuredAt: new Date().toISOString(),
              },
            });
          } catch {
            // Sessizce sonraki 60 sn döngüsünü bekle
          }
        },
        () => {},
      );
    }, BUSINESS_RULES.BR18_LOCATION_UPDATE_INTERVAL_SECONDS * 1000);
    return () => clearInterval(interval);
  }, [locationSharing, tripId]);

  if (loading) return <div className="card empty-state">Bugün ekranı yükleniyor...</div>;
  if (!data) {
    return (
      <section className="card">
        <div className="alert alert-error">{error || 'Bugün verisi alınamadı.'}</div>
        <Link to={`/gezilerim/${tripId}/plan`} className="btn btn-secondary">
          Plana Dön
        </Link>
      </section>
    );
  }

  const visitEvents = (data.events || []).filter((e) => e.eventType === 'visit');

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <h1 className="page-title">
            {data.tripName} · {data.dayIndex}. Gün ({formatDate(data.todayDate)})
          </h1>
        </div>

        <button type="button" className="btn btn-secondary" onClick={toggleLocationSharing}>
          {locationSharing ? 'Konum Paylaşımını Kapat' : 'Konum Paylaşımını Aç'}
        </button>
      </div>

      <TripTabs tripId={tripId} status="in_progress" />

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {/* Sıradaki Ziyaret Kartı */}
      <article className="card">
        <div className="venue-card-top">
          <div>
            <div className="form-hint">Sıradaki Ziyaret</div>
            <strong>
              {data.nextPendingEvent
                ? `${data.nextPendingEvent.venueName} (${data.nextPendingEvent.startTime})`
                : 'Bugün için bekleyen ziyaret kalmadı'}
            </strong>
          </div>
          {data.nextPendingEvent && (
            <span className="pill">
              Kalan süre: {formatDurationMinutes(data.nextPendingEvent.minutesRemaining)}
            </span>
          )}
        </div>

        {data.isOwner && data.canUndo && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => sendTrackingAction({ action: 'undo' })}
            >
              Son İşaretlemeyi Geri Al (5 dk)
            </button>
          </div>
        )}
      </article>

      {/* FR-35: Konuma göre varış sorusu */}
      {data.isOwner && proximityPrompt?.askArrival && (
        <div className="alert alert-info stack">
          <strong>{proximityPrompt.message}</strong>
          <div className="admin-venue-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const evId = proximityPrompt.eventId;
                setProximityPrompt(null);
                sendTrackingAction({ action: 'check_in', eventId: evId });
              }}
            >
              Evet, buradayım
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setProximityPrompt(null)}
            >
              Hayır
            </button>
          </div>
        </div>
      )}

      {/* FR-32: Planlanan süre dolduğunda uzatma sorusu */}
      {data.isOwner && data.extensionPrompt && (
        <div className="alert alert-info stack">
          <strong>{data.extensionPrompt.message}</strong>
          <div className="admin-venue-actions">
            {data.extensionPrompt.options.map((opt) => (
              <button
                key={opt.extraMinutes}
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  sendTrackingAction({
                    action: 'extend',
                    eventId: data.extensionPrompt.eventId,
                    extraMinutes: opt.extraMinutes,
                  })
                }
              >
                {opt.label}
                {opt.warning ? ` (${opt.warning})` : ''}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() =>
                sendTrackingAction({
                  action: 'check_out',
                  eventId: data.extensionPrompt.eventId,
                })
              }
            >
              Ayrılıyorum
            </button>
          </div>
        </div>
      )}

      {/* FR-34: Erken bitiş bildirimi */}
      {data.isOwner && earlyFinishPrompt && (
        <div className="alert alert-info stack">
          <strong>{earlyFinishPrompt.message}</strong>
          <div className="admin-venue-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                setEarlyFinishPrompt(null);
                sendTrackingAction({ action: 'pull_forward' });
              }}
            >
              Kalan programı öne çek
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEarlyFinishPrompt(null)}
            >
              Böyle kalsın
            </button>
          </div>
        </div>
      )}

      {/* FR-33.3: Gecikmede kurala uymayan ziyaretler için seçenekler */}
      {data.isOwner && data.conflictResolutions?.length > 0 && (
        <div className="alert alert-error stack">
          {data.conflictResolutions.map((c) => (
            <div key={c.eventId} className="stack" style={{ gap: 8 }}>
              <strong>
                {c.venueName}: {c.arrivalTime} varışında{' '}
                {formatDurationMinutes(c.visitMinutes)} sığmıyor
                {c.closeTime ? ` (kapanış ${c.closeTime})` : ''}.
              </strong>
              <div className="admin-venue-actions">
                {c.canMoveTomorrow && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() =>
                      sendTrackingAction({
                        action: 'replan_resolve',
                        eventId: c.eventId,
                        resolution: 'move_tomorrow',
                      })
                    }
                  >
                    Yarına taşı
                  </button>
                )}
                {c.shortenToMinutes && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() =>
                      sendTrackingAction({
                        action: 'replan_resolve',
                        eventId: c.eventId,
                        resolution: 'shorten',
                        shortenToMinutes: c.shortenToMinutes,
                      })
                    }
                  >
                    Ziyaret süresini {formatDurationMinutes(c.shortenToMinutes)} yap
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() =>
                    sendTrackingAction({
                      action: 'replan_resolve',
                      eventId: c.eventId,
                      resolution: 'remove',
                    })
                  }
                >
                  Plandan çıkar
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    sendTrackingAction({
                      action: 'replan_resolve',
                      eventId: c.eventId,
                      resolution: 'continue_anyway',
                    })
                  }
                >
                  Yine de devam et
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Bugünün Çizelgesi */}
      <article className="card stack">
        <h2 className="section-title">Bugünün Ziyaretleri</h2>
        {visitEvents.map((ev) => (
          <div key={ev.id} className="review-item">
            <div className="venue-card-top">
              <div>
                <strong>
                  {ev.startTime}–{ev.endTime} · {ev.venueName}
                </strong>
                <div className="chip-group" style={{ marginTop: 4 }}>
                  <span className="pill">{VISIT_STATUS_LABELS[ev.visitStatus] || ev.visitStatus}</span>
                  {ev.mayMiss && <span className="pill pill-pending">Yetişemeyebilir</span>}
                </div>
              </div>

              {/* FR-31.7: Üyeler salt okunur görür; işaretleme düğmeleri yalnızca Gezi Sahibine gösterilir */}
              {data.isOwner && (
                <div className="admin-venue-actions">
                  {ev.visitStatus === 'pending' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy}
                        onClick={() => sendTrackingAction({ action: 'check_in', eventId: ev.id })}
                      >
                        Buradayım
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`"${ev.venueName}" ziyaretini atlamak istediğinize emin misiniz?`)) {
                            sendTrackingAction({ action: 'skip', eventId: ev.id });
                          }
                        }}
                      >
                        Atla
                      </button>
                    </>
                  )}
                  {ev.visitStatus === 'checked_in' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => sendTrackingAction({ action: 'check_out', eventId: ev.id })}
                    >
                      Ayrıldım
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
      </article>
    </section>
  );
}
