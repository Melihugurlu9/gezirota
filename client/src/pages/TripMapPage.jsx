import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import L from 'leaflet';
import { apiRequest } from '../api/client.js';
import TripTabs from '../components/TripTabs.jsx';

export default function TripMapPage() {
  const { tripId } = useParams();
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const layerGroupRef = useRef(null);

  const [mapData, setMapData] = useState(null);
  const [selectedDay, setSelectedDay] = useState(null);
  const [etaData, setEtaData] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [tileError, setTileError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Buluşma noktası formu (Sahip için Devam Ediyor gezide)
  const [mpTime, setMpTime] = useState('15:00');
  const [mpNote, setMpNote] = useState('');
  const [selectingMp, setSelectingMp] = useState(false);
  const [isOwner, setIsOwner] = useState(false);

  const loadMap = useCallback(
    async (dayIdx = selectedDay) => {
      try {
        const queryStr = dayIdx ? `?dayIndex=${dayIdx}` : '';
        const [mRes, planRes, etaRes] = await Promise.all([
          apiRequest(`/api/trips/${tripId}/map${queryStr}`),
          apiRequest(`/api/trips/${tripId}/plan`),
          apiRequest(`/api/trips/${tripId}/meeting-point/eta`).catch(() => null),
        ]);
        setMapData(mRes);
        setSelectedDay(mRes.selectedDayIndex);
        setIsOwner(Boolean(planRes.isOwner));
        setEtaData(etaRes);
        setError('');
      } catch (err) {
        setError(err.message || 'Harita verisi yüklenemedi.');
      } finally {
        setLoading(false);
      }
    },
    [selectedDay, tripId],
  );

  useEffect(() => {
    loadMap();
  }, [loadMap]);

  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return undefined;

    const map = L.map(mapContainerRef.current, { center: [38.9, 32.0], zoom: 6 });
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap katkıda bulunanlar',
      maxZoom: 19,
    });
    tiles.on('tileerror', () => setTileError(true));
    tiles.on('tileload', () => setTileError(false));
    tiles.addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      layerGroupRef.current = null;
    };
  }, [loading]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    const group = layerGroupRef.current;
    if (!map || !group || !mapData) return;

    group.clearLayers();
    const bounds = [];

    // 1. Ziyaret işaretleri (gününe göre renk + sıra numarası – FR-27.3)
    for (const m of mapData.markers || []) {
      const icon = L.divIcon({
        className: 'custom-pin',
        html: `<div style="background:${m.color};color:#fff;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.4);">${m.sequence}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      L.marker([m.latitude, m.longitude], { icon })
        .bindPopup(`<strong>${m.dayIndex}. Gün #${m.sequence}: ${m.venueName}</strong><br/>${m.startTime}–${m.endTime}`)
        .addTo(group);
      bounds.push([m.latitude, m.longitude]);
    }

    // 2. Seçili günün yol çizgileri (FR-27.4)
    for (const pl of mapData.polylines || []) {
      const coords = (pl.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]);
      if (coords.length > 0) {
        L.polyline(coords, { color: '#0f766e', weight: 4, opacity: 0.85 }).addTo(group);
      }
    }

    // 3. Konum paylaşımı açık üyeler (baş harfler + "N dk önce", 5 dk eski soluk – FR-42.5)
    for (const loc of mapData.locations || []) {
      const opacity = loc.isStale ? 0.45 : 1;
      const icon = L.divIcon({
        className: 'member-pin',
        html: `<div style="opacity:${opacity};background:#1d4ed8;color:#fff;padding:4px 8px;border-radius:999px;font-weight:700;font-size:12px;border:2px solid #fff;white-space:nowrap;">${loc.initials} (${loc.minutesAgo} dk önce)</div>`,
        iconSize: [90, 26],
        iconAnchor: [45, 13],
      });
      L.marker([loc.latitude, loc.longitude], { icon }).addTo(group);
      bounds.push([loc.latitude, loc.longitude]);
    }

    // 4. Buluşma noktası (FR-44)
    if (mapData.meetingPoint) {
      const mp = mapData.meetingPoint;
      const icon = L.divIcon({
        className: 'mp-pin',
        html: `<div style="background:#b91c1c;color:#fff;padding:4px 8px;border-radius:8px;font-weight:700;font-size:12px;border:2px solid #fff;white-space:nowrap;">Buluşma ${mp.meetingTime}</div>`,
        iconSize: [100, 26],
        iconAnchor: [50, 13],
      });
      L.marker([mp.latitude, mp.longitude], { icon })
        .bindPopup(`<strong>Buluşma Noktası (${mp.meetingTime})</strong>${mp.note ? `<br/>${mp.note}` : ''}`)
        .addTo(group);
      bounds.push([mp.latitude, mp.longitude]);
    }

    if (bounds.length > 0) {
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
    }
  }, [mapData]);

  // Haritada tıklayarak buluşma noktası seçme (FR-44.1)
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !selectingMp) return undefined;

    const handleClick = async (e) => {
      try {
        await apiRequest(`/api/trips/${tripId}/meeting-point`, {
          method: 'PUT',
          body: {
            latitude: e.latlng.lat,
            longitude: e.latlng.lng,
            meetingTime: mpTime,
            note: mpNote,
          },
        });
        setSelectingMp(false);
        await loadMap();
      } catch (err) {
        setError(err.message);
      }
    };
    map.on('click', handleClick);
    return () => {
      map.off('click', handleClick);
    };
  }, [loadMap, mpNote, mpTime, selectingMp, tripId]);

  if (loading) return <div className="card empty-state">Harita yükleniyor...</div>;

  return (
    <section className="stack">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <Link to="/gezilerim" className="form-hint">
            ← Gezilerime dön
          </Link>
          <h1 className="page-title">Gezi Haritası: {mapData?.tripName}</h1>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setIsFullscreen((v) => !v);
            setTimeout(() => mapInstanceRef.current?.invalidateSize(), 150);
          }}
        >
          {isFullscreen ? 'Tam Ekrandan Çık' : 'Tam Ekran Harita'}
        </button>
      </div>

      {mapData && <TripTabs tripId={tripId} status={mapData.status} />}

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {mapData?.routeLineWarning && (
        <div className="alert alert-info" role="status">
          {mapData.routeLineWarning}
        </div>
      )}
      {tileError && (
        <div className="alert alert-error" role="status">
          Harita yüklenemedi.
        </div>
      )}

      {/* Gün Seçici */}
      <div className="chip-group">
        {(mapData?.days || []).map((d) => (
          <button
            key={d.dayIndex}
            type="button"
            className={`chip-btn${selectedDay === d.dayIndex ? ' active' : ''}`}
            onClick={() => {
              setSelectedDay(d.dayIndex);
              loadMap(d.dayIndex);
            }}
          >
            {d.dayIndex}. Gün ({d.date})
          </button>
        ))}
      </div>

      {/* Buluşma Noktası & Canlı Varış Süresi (FR-44) */}
      {etaData?.hasMeetingPoint && (
        <div className="alert alert-info">
          <strong>
            Buluşma Noktası ({etaData.meetingPoint.meetingTime})
            {etaData.meetingPoint.note ? `: ${etaData.meetingPoint.note}` : ''}
          </strong>
          <div>
            {etaData.available
              ? `Tahmini varış süreniz: ${etaData.durationMinutes} dk${
                  etaData.isWalkingFallbackForTransit ? ' (Yürüyerek)' : ''
                }`
              : etaData.reason}
          </div>
        </div>
      )}

      {isOwner && mapData?.status === 'in_progress' && (
        <article className="card">
          <div className="hours-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            <input
              type="text"
              className="form-input"
              style={{ maxWidth: 100 }}
              value={mpTime}
              onChange={(e) => setMpTime(e.target.value)}
              placeholder="15:00"
              aria-label="Buluşma saati"
            />
            <input
              type="text"
              className="form-input"
              style={{ maxWidth: 240 }}
              value={mpNote}
              onChange={(e) => setMpNote(e.target.value)}
              placeholder="Buluşma notu (0-60 krk)"
              aria-label="Buluşma notu"
            />
            <button
              type="button"
              className={`btn ${selectingMp ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setSelectingMp((v) => !v)}
            >
              {selectingMp ? 'Haritadan Nokta Seçin...' : 'Buluşma Noktası Belirle'}
            </button>
          </div>
        </article>
      )}

      <div
        className={isFullscreen ? 'map-fullscreen-wrap' : 'card'}
        style={isFullscreen ? undefined : { padding: 12 }}
      >
        {isFullscreen && (
          <button
            type="button"
            className="btn btn-primary"
            style={{ position: 'fixed', top: 12, right: 12, zIndex: 1001 }}
            onClick={() => {
              setIsFullscreen(false);
              setTimeout(() => mapInstanceRef.current?.invalidateSize(), 150);
            }}
          >
            Kapat
          </button>
        )}
        <div
          ref={mapContainerRef}
          className="venue-map-box"
          style={{ height: isFullscreen ? '100vh' : 420 }}
          aria-label="Gezi haritası"
        />
        <p className="form-hint" style={{ marginTop: 6, marginBottom: 0 }}>
          © OpenStreetMap katkıda bulunanlar
        </p>
      </div>
    </section>
  );
}
