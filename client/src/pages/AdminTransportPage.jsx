import React, { useCallback, useEffect, useState } from 'react';
import { formatDateTime } from '@gezirota/shared/locale';
import { apiRequest } from '../api/client.js';

const MODE_LABELS = {
  walking: 'Yürüyerek',
  driving: 'Araçla',
  cycling: 'Bisikletle',
  transit: 'Toplu taşıma',
};

export default function AdminTransportPage() {
  const [statusData, setStatusData] = useState(null);
  const [speeds, setSpeeds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshingKey, setRefreshingKey] = useState('');
  const [savingMode, setSavingMode] = useState('');
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, speedsRes] = await Promise.all([
        apiRequest('/api/admin/transport'),
        apiRequest('/api/admin/transport/speeds'),
      ]);
      setStatusData(statusRes);
      setSpeeds(speedsRes.settings || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Ulaşım verileri yüklenemedi.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleRefresh(city, mode) {
    const key = `${city}::${mode}`;
    setRefreshingKey(key);
    setFeedback({ type: '', text: '' });
    try {
      const res = await apiRequest('/api/admin/transport/refresh', {
        method: 'POST',
        body: { city, mode },
      });
      if (res.error) {
        setFeedback({ type: 'error', text: `${city} (${MODE_LABELS[mode]}): ${res.error}` });
      } else {
        setFeedback({
          type: 'success',
          text: `${city} (${MODE_LABELS[mode]}) için ${res.updatedCount} kayıt güncellendi.`,
        });
      }
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setRefreshingKey('');
    }
  }

  function updateLocalSpeed(mode, patch) {
    setSpeeds((prev) => prev.map((s) => (s.mode === mode ? { ...s, ...patch } : s)));
  }

  async function handleSaveSpeed(setting) {
    setSavingMode(setting.mode);
    setFeedback({ type: '', text: '' });
    try {
      await apiRequest(`/api/admin/transport/speeds/${setting.mode}`, {
        method: 'PUT',
        body: {
          speedKmh: Number(setting.speedKmh),
          fixedMinutes: Number(setting.fixedMinutes),
        },
      });
      setFeedback({
        type: 'success',
        text: `${MODE_LABELS[setting.mode]} ortalama hız ayarları kaydedildi.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSavingMode('');
    }
  }

  if (loading) {
    return <div className="card empty-state">Ulaşım verisi yükleniyor...</div>;
  }

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Ulaşım Verisi ve Ortalama Hız Ayarları</h1>
          <p className="form-hint">
            ORS Matrix süre tablosu durumu ve BR-10 ortalama değer parametreleri (FR-29).
          </p>
        </div>
        {statusData?.summary && (
          <span className="pill pill-accepted">
            Gerçek Veri: {statusData.summary.realCount} / {statusData.summary.totalPairs} (%
            {Math.round(statusData.summary.ratio * 100)})
          </span>
        )}
      </div>

      {feedback.text && (
        <div
          className={`alert ${feedback.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      {/* FR-29.1: Ulaşım verisi durumu tablosu */}
      <article className="card">
        <h2 className="section-title">Süre Tablosu Durumu</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Şehir</th>
                <th>Tür</th>
                <th>Toplam Çift</th>
                <th>Gerçek</th>
                <th>Eksik</th>
                <th>Son Başarılı</th>
                <th>Son Hata</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {(statusData?.rows || []).map((row) => {
                const key = `${row.city}::${row.mode}`;
                return (
                  <tr key={key}>
                    <td>{row.city}</td>
                    <td>{MODE_LABELS[row.mode] || row.mode}</td>
                    <td>{row.totalPairs}</td>
                    <td>{row.realCount}</td>
                    <td>{row.missingCount}</td>
                    <td>{row.lastSuccessAt ? formatDateTime(row.lastSuccessAt) : '—'}</td>
                    <td style={{ maxWidth: 220 }}>{row.lastError || '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={refreshingKey === key}
                        onClick={() => handleRefresh(row.city, row.mode)}
                      >
                        {refreshingKey === key ? 'Güncelleniyor...' : 'Şimdi güncelle'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </article>

      {/* Ulaşım verisi bekleyen mekanlar */}
      {statusData?.pendingVenues?.length > 0 && (
        <article className="card">
          <h2 className="section-title">
            Ulaşım Verisi Bekleyen Mekanlar ({statusData.pendingVenues.length})
          </h2>
          <ul className="notif-list">
            {statusData.pendingVenues.map((v) => (
              <li key={v.id} className="notif-item">
                <span>
                  <strong>{v.name}</strong> ({v.city} · {v.category})
                </span>
                <span className="pill pill-pending">Bekleniyor</span>
              </li>
            ))}
          </ul>
        </article>
      )}

      {/* FR-29.3: Ortalama hız ayarları */}
      <article className="card">
        <h2 className="section-title">Ortalama Hız Ayarları (BR-10)</h2>
        <div className="stack">
          {speeds.map((s) => (
            <div key={s.mode} className="hours-row">
              <strong style={{ minWidth: 120 }}>{MODE_LABELS[s.mode] || s.mode}</strong>

              <div className="form-group" style={{ marginBottom: 0, minWidth: 140 }}>
                <label className="form-hint" htmlFor={`speed-${s.mode}`}>
                  Hız ({s.range.minSpeedKmh}–{s.range.maxSpeedKmh} km/sa)
                </label>
                <input
                  id={`speed-${s.mode}`}
                  type="number"
                  step="0.5"
                  min={s.range.minSpeedKmh}
                  max={s.range.maxSpeedKmh}
                  className="form-input"
                  value={s.speedKmh}
                  onChange={(e) => updateLocalSpeed(s.mode, { speedKmh: e.target.value })}
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0, minWidth: 140 }}>
                <label className="form-hint" htmlFor={`fixed-${s.mode}`}>
                  Sabit pay ({s.mode === 'driving' ? '10 dk sabit' : `${s.range.minFixedMinutes}–${s.range.maxFixedMinutes} dk`})
                </label>
                <input
                  id={`fixed-${s.mode}`}
                  type="number"
                  step="1"
                  min={s.range.minFixedMinutes}
                  max={s.range.maxFixedMinutes}
                  disabled={s.mode === 'driving'}
                  className="form-input"
                  value={s.fixedMinutes}
                  onChange={(e) => updateLocalSpeed(s.mode, { fixedMinutes: e.target.value })}
                />
              </div>

              <button
                type="button"
                className="btn btn-primary"
                disabled={savingMode === s.mode}
                onClick={() => handleSaveSpeed(s)}
              >
                {savingMode === s.mode ? 'Kaydediliyor...' : 'Kaydet'}
              </button>
            </div>
          ))}
        </div>
      </article>
    </section>
  );
}
