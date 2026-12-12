import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { TRIP_VISIBILITIES } from '@gezirota/shared/businessRules';
import { formatDateTime } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import TripTabs from '../components/TripTabs.jsx';

export default function TripGroupPage() {
  const { tripId } = useParams();
  const navigate = useNavigate();
  const { features } = useAuth();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [rejectReasons, setRejectReasons] = useState({});

  const loadGroup = useCallback(async () => {
    try {
      const res = await apiRequest(`/api/trips/${tripId}/group`);
      setData(res);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Grup bilgileri yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => {
    loadGroup();
  }, [loadGroup]);

  async function handleVisibility(visibility, regenerateCode = false) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      await apiRequest(`/api/trips/${tripId}/visibility`, {
        method: 'PATCH',
        body: { visibility, regenerateCode },
      });
      await loadGroup();
      setFeedback({ type: 'success', text: 'Paylaşım ayarları güncellendi.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleDecision(requestId, decision) {
    setBusy(true);
    setFeedback({ type: '', text: '' });
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/join-requests/${requestId}/decision`, {
        method: 'POST',
        body: { decision, rejectionReason: rejectReasons[requestId] || '' },
      });
      setData(updated);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(memberUserId, memberName) {
    if (!window.confirm(`"${memberName}" üyesini geziden çıkarmak istediğinize emin misiniz?`)) return;
    setBusy(true);
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/members/${memberUserId}`, {
        method: 'DELETE',
      });
      setData(updated);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function handleLeaveTrip() {
    if (!window.confirm('Geziden ayrılmak istediğinize emin misiniz?')) return;
    setBusy(true);
    try {
      await apiRequest(`/api/trips/${tripId}/members/me`, { method: 'DELETE' });
      navigate('/gezilerim', { replace: true });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
      setBusy(false);
    }
  }

  async function handleSuggestionDecision(sugId, decision) {
    setBusy(true);
    try {
      const updated = await apiRequest(`/api/trips/${tripId}/suggestions/${sugId}/decision`, {
        method: 'POST',
        body: { decision },
      });
      setData(updated);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  if (loading || !data) return <div className="card empty-state">Grup yükleniyor...</div>;

  const { trip, isOwner, members, pendingRequests, suggestions } = data;
  const shareUrl = trip.shareCode ? `${window.location.origin}/paylas/${trip.shareCode}` : '';

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <h1 className="page-title">Grup: {trip.name}</h1>
        </div>
        {!isOwner && ['planned', 'in_progress'].includes(trip.status) && (
          <button
            type="button"
            className="btn btn-danger-outline"
            disabled={busy}
            onClick={handleLeaveTrip}
          >
            Geziden Ayrıl
          </button>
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

      {/* FR-36: Görünürlük ve paylaşım bağlantısı (Yalnız Sahip) */}
      {isOwner && (
        <article className="card stack">
          <h2 className="section-title">Görünürlük ve Paylaşım Bağlantısı</h2>
          <div className="chip-group">
            <button
              type="button"
              className={`chip-btn${trip.visibility === TRIP_VISIBILITIES.PRIVATE ? ' active' : ''}`}
              disabled={busy}
              onClick={() => handleVisibility(TRIP_VISIBILITIES.PRIVATE)}
            >
              Özel
            </button>
            <button
              type="button"
              className={`chip-btn${trip.visibility === TRIP_VISIBILITIES.LINK ? ' active' : ''}`}
              disabled={busy || trip.status !== 'planned'}
              onClick={() => handleVisibility(TRIP_VISIBILITIES.LINK)}
            >
              Bağlantıyla paylaşılan
            </button>
            {features.discover && (
              <button
                type="button"
                className={`chip-btn${trip.visibility === TRIP_VISIBILITIES.PUBLIC ? ' active' : ''}`}
                disabled={busy || trip.status !== 'planned'}
                onClick={() => handleVisibility(TRIP_VISIBILITIES.PUBLIC)}
              >
                Herkese açık
              </button>
            )}
          </div>

          {shareUrl && (
            <div className="hours-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
              <input type="text" readOnly className="form-input" value={shareUrl} style={{ flex: 1 }} />
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl);
                  setFeedback({ type: 'success', text: 'Paylaşım bağlantısı kopyalandı.' });
                }}
              >
                Bağlantıyı Kopyala
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => handleVisibility(trip.visibility, true)}
              >
                Bağlantıyı Yenile
              </button>
            </div>
          )}
        </article>
      )}

      {/* Üyeler */}
      <article className="card stack">
        <h2 className="section-title">
          Gezi Kişileri ({trip.peopleCount} / {trip.maxPeople})
        </h2>
        {members.map((m) => (
          <div key={m.id} className="review-item">
            <div className="venue-card-top">
              <div>
                <strong>{m.name}</strong>{' '}
                <span className="pill">
                  {m.role === 'owner' ? 'Sahip' : m.role === 'member' ? 'Üye' : 'Hesapsız'}
                </span>
              </div>
              {isOwner && m.role === 'member' && ['planned', 'in_progress'].includes(trip.status) && (
                <button
                  type="button"
                  className="btn btn-danger-outline"
                  disabled={busy}
                  onClick={() => handleRemoveMember(m.userId, m.name)}
                >
                  Çıkar
                </button>
              )}
            </div>
          </div>
        ))}
      </article>

      {/* FR-40: Bekleyen Katılma İstekleri (Yalnız Sahip) */}
      {isOwner && (
        <article className="card stack">
          <h2 className="section-title">Bekleyen Katılma İstekleri ({pendingRequests.length})</h2>
          {pendingRequests.length === 0 ? (
            <p className="form-hint">Bekleyen katılma isteği bulunmuyor.</p>
          ) : (
            pendingRequests.map((req) => (
              <div key={req.id} className="review-item stack">
                <div className="venue-card-top">
                  <strong>{req.senderName}</strong>
                  <span className="form-hint">{formatDateTime(req.createdAt)}</span>
                </div>
                <div className="form-hint">
                  Yaş grubu: {req.ageGroup} · {req.isStudent ? 'Öğrenci' : 'Öğrenci değil'}
                  {req.note ? ` · Not: ${req.note}` : ''}
                </div>
                <div className="hours-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                  <input
                    type="text"
                    className="form-input"
                    style={{ flex: 1 }}
                    placeholder="Ret gerekçesi (isteğe bağlı)"
                    value={rejectReasons[req.id] || ''}
                    onChange={(e) =>
                      setRejectReasons((prev) => ({ ...prev, [req.id]: e.target.value }))
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => handleDecision(req.id, 'accept')}
                  >
                    Onayla
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={busy}
                    onClick={() => handleDecision(req.id, 'reject')}
                  >
                    Reddet
                  </button>
                </div>
              </div>
            ))
          )}
        </article>
      )}

      {/* FR-45: Mekan Önerileri */}
      {suggestions.length > 0 && (
        <article className="card stack">
          <h2 className="section-title">Mekan Önerileri</h2>
          {suggestions.map((s) => (
            <div key={s.id} className="review-item">
              <div className="venue-card-top">
                <div>
                  <strong>{s.venueName}</strong> ({s.userName})
                </div>
                {isOwner && s.status === 'pending' ? (
                  <div className="admin-venue-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => handleSuggestionDecision(s.id, 'accept')}
                    >
                      Kabul Et
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-outline"
                      disabled={busy}
                      onClick={() => handleSuggestionDecision(s.id, 'reject')}
                    >
                      Reddet
                    </button>
                  </div>
                ) : (
                  <span className="pill">{s.status}</span>
                )}
              </div>
            </div>
          ))}
        </article>
      )}
    </section>
  );
}
