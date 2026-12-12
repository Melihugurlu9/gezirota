import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AGE_GROUPS } from '@gezirota/shared/businessRules';
import { formatDate } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

export default function TripPreviewPage() {
  const { code, tripId } = useParams();
  const navigate = useNavigate();

  const [preview, setPreview] = useState(null);
  const [ageGroup, setAgeGroup] = useState('18-64');
  const [isStudent, setIsStudent] = useState(false);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadPreview = useCallback(async () => {
    setLoading(true);
    try {
      const endpoint = code
        ? `/api/trips/preview/code/${encodeURIComponent(code)}`
        : `/api/trips/${tripId}/preview`;
      const res = await apiRequest(endpoint);
      if (res.actionState === 'already_member') {
        navigate(`/gezilerim/${res.tripId}/plan`, { replace: true });
        return;
      }
      setPreview(res);
      setError('');
    } catch (err) {
      setError(err.message || 'Önizleme yüklenemedi.');
    } finally {
      setLoading(false);
    }
  }, [code, navigate, tripId]);

  useEffect(() => {
    loadPreview();
  }, [loadPreview]);

  async function handleJoinRequest(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/trips/${preview.tripId}/join-requests`, {
        method: 'POST',
        body: { shareCode: code || undefined, ageGroup, isStudent, note },
      });
      await loadPreview();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleWithdraw() {
    if (!preview?.pendingRequestId) return;
    setBusy(true);
    try {
      await apiRequest(`/api/join-requests/${preview.pendingRequestId}`, { method: 'DELETE' });
      await loadPreview();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="card empty-state">Önizleme yükleniyor...</div>;
  if (error && !preview) {
    return (
      <section className="card">
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      </section>
    );
  }

  return (
    <section className="stack">
      <div className="card">
        <h1 className="page-title" style={{ marginBottom: 6 }}>
          {preview.name}
        </h1>
        <p className="form-hint" style={{ marginBottom: 12 }}>
          {preview.city} · {formatDate(preview.startDate)} – {formatDate(preview.endDate)} · Sahip:{' '}
          {preview.ownerName} · Kişi sayısı: {preview.peopleCount} (Boş yer:{' '}
          {preview.availableSpots})
        </p>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        {preview.actionState === 'can_request' && (
          <form onSubmit={handleJoinRequest} className="stack" style={{ gap: 10 }}>
            <div className="filter-grid">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="prev-age">
                  Yaş Grubunuz
                </label>
                <select
                  id="prev-age"
                  className="form-input"
                  value={ageGroup}
                  onChange={(e) => setAgeGroup(e.target.value)}
                >
                  {AGE_GROUPS.map((ag) => (
                    <option key={ag} value={ag}>
                      {ag}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ justifyContent: 'flex-end', marginBottom: 0 }}>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={isStudent}
                    onChange={(e) => setIsStudent(e.target.checked)}
                  />
                  <span>Öğrenciyim</span>
                </label>
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" htmlFor="prev-note">
                Not (İsteğe bağlı, en fazla 200 karakter)
              </label>
              <input
                id="prev-note"
                type="text"
                maxLength={200}
                className="form-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>

            <div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Katılma isteği gönder
              </button>
            </div>
          </form>
        )}

        {preview.actionState === 'pending_request' && (
          <div className="admin-venue-actions">
            <span className="pill pill-pending">İsteğiniz beklemede</span>
            <button type="button" className="btn btn-danger-outline" disabled={busy} onClick={handleWithdraw}>
              Geri çek
            </button>
          </div>
        )}

        {preview.actionState === 'full' && <span className="pill">Gezi dolu</span>}
        {preview.actionState === 'cooldown' && (
          <span className="pill pill-rejected">
            Yeniden istek için {preview.cooldownHoursRemaining} saat kaldı
          </span>
        )}
        {preview.actionState === 'draft_editing' && (
          <span className="pill">Bu gezi şu an düzenleniyor</span>
        )}
        {preview.actionState === 'closed' && (
          <span className="pill">Bu geziye artık katılınamaz</span>
        )}
      </div>

      {/* Gün gün ziyaret edilecek mekanlar ve sırası (saatler, maliyet, sohbet, konum GÖRÜNMEZ – FR-38) */}
      <article className="card stack">
        <h2 className="section-title">Ziyaret Edilecek Mekanlar</h2>
        {preview.days.map((d) => (
          <div key={d.dayIndex} className="review-item">
            <strong>
              {d.dayIndex}. Gün ({formatDate(d.date)})
            </strong>
            <p className="form-hint" style={{ margin: '4px 0 0' }}>
              {d.venues.length > 0 ? d.venues.join(' → ') : 'Mekan yerleştirilmedi'}
            </p>
          </div>
        ))}
      </article>
    </section>
  );
}
