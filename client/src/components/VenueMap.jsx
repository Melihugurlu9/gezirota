import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';

/**
 * Leaflet + OpenStreetMap Harita Bileşeni (FR-08, FR-09, FR-27, IF-05)
 * - Haritada "© OpenStreetMap katkıda bulunanlar" ibaresi görünür.
 * - Görüntü alınamazsa "Harita yüklenemedi." uyarısı gösterilir.
 * - selectable=true iken haritaya tıklayarak enlem/boylam seçilebilir (FR-09).
 */
export default function VenueMap({
  latitude,
  longitude,
  label = 'Mekan konumu',
  selectable = false,
  onSelectLocation = null,
  height = 280,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const [tileError, setTileError] = useState(false);

  const hasValidCoords = Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
  const centerLat = hasValidCoords ? Number(latitude) : 39.0;
  const centerLng = hasValidCoords ? Number(longitude) : 32.0;

  useEffect(() => {
    if (!containerRef.current) return undefined;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLng],
      zoom: hasValidCoords ? 14 : 6,
    });

    const tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap katkıda bulunanlar',
      maxZoom: 19,
    });

    tileLayer.on('tileerror', () => {
      setTileError(true);
    });
    tileLayer.on('tileload', () => {
      setTileError(false);
    });

    tileLayer.addTo(map);
    mapRef.current = map;

    if (hasValidCoords) {
      markerRef.current = L.circleMarker([centerLat, centerLng], {
        radius: 9,
        color: '#0f766e',
        fillColor: '#14b8a6',
        fillOpacity: 0.9,
        weight: 2,
      })
        .addTo(map)
        .bindPopup(label);
    }

    if (selectable && typeof onSelectLocation === 'function') {
      map.on('click', (e) => {
        const nextLat = Math.round(e.latlng.lat * 10000) / 10000;
        const nextLng = Math.round(e.latlng.lng * 10000) / 10000;
        onSelectLocation({ latitude: nextLat, longitude: nextLng });
      });
    }

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // İlk kurulumda harita oluşturulur; koordinat değişimi aşağıdaki effect ile güncellenir
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectable]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !hasValidCoords) return;

    const lat = Number(latitude);
    const lng = Number(longitude);

    if (markerRef.current) {
      markerRef.current.setLatLng([lat, lng]);
    } else {
      markerRef.current = L.circleMarker([lat, lng], {
        radius: 9,
        color: '#0f766e',
        fillColor: '#14b8a6',
        fillOpacity: 0.9,
        weight: 2,
      })
        .addTo(map)
        .bindPopup(label);
    }
    map.setView([lat, lng], Math.max(map.getZoom(), 13));
  }, [hasValidCoords, label, latitude, longitude]);

  return (
    <div style={{ width: '100%' }}>
      {tileError && (
        <div className="alert alert-error" role="status" style={{ marginBottom: 8 }}>
          Harita yüklenemedi.
        </div>
      )}
      <div
        ref={containerRef}
        className="venue-map-box"
        style={{ height }}
        aria-label={selectable ? 'Haritadan konum seçin' : 'Mekan konum haritası'}
      />
      <p className="form-hint" style={{ marginTop: 6 }}>
        © OpenStreetMap katkıda bulunanlar
        {selectable ? ' · Konum seçmek için haritaya tıklayın.' : ''}
      </p>
    </div>
  );
}
