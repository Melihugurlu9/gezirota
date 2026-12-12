import { SYSTEM_LIMITS, TRANSPORT_MODES } from '@gezirota/shared/businessRules';
import { env } from '../config/env.js';

const ORS_PROFILES = Object.freeze({
  [TRANSPORT_MODES.WALKING]: 'foot-walking',
  [TRANSPORT_MODES.DRIVING]: 'driving-car',
  [TRANSPORT_MODES.CYCLING]: 'cycling-regular',
});

let mockOrsMatrixFn = null;
let mockOrsDirectionsFn = null;

export function setOrsClientMock(fn) {
  mockOrsMatrixFn = fn;
}

export function resetOrsClientMock() {
  mockOrsMatrixFn = null;
}

export function setOrsDirectionsMock(fn) {
  mockOrsDirectionsFn = fn;
}

export function resetOrsDirectionsMock() {
  mockOrsDirectionsFn = null;
}

function buildDeterministicMockMatrix(locations, mode) {
  const speedsKmh = {
    walking: 4.5,
    driving: 28.0,
    cycling: 14.0,
  };
  const speed = speedsKmh[mode] || 15;
  const n = locations.length;
  const durations = Array.from({ length: n }, () => Array(n).fill(0));
  const distances = Array.from({ length: n }, () => Array(n).fill(0));

  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const [lng1, lat1] = locations[i];
      const [lng2, lat2] = locations[j];
      const dLat = (lat2 - lat1) * 111000;
      const dLng = (lng2 - lng1) * 85000;
      const roadMeters = Math.max(250, Math.round(Math.hypot(dLat, dLng) * 1.32));
      const sec = Math.max(60, Math.round((roadMeters / 1000 / speed) * 3600));
      distances[i][j] = roadMeters;
      durations[i][j] = sec;
    }
  }
  return { durations, distances };
}

/**
 * SRS §3.3.2 IF-01: OpenRouteService Matrix API Çağrısı
 * - Taban adres: https://api.heigit.org
 * - Yol: POST /openrouteservice/v2/matrix/{profil}
 * - Koordinat sırası: [boylam, enlem]
 * - Zaman aşımı: 5 saniye (NFR-14)
 */
export async function fetchOrsMatrix({ mode, locations }) {
  const profile = ORS_PROFILES[mode];
  if (!profile) {
    throw new Error(`ORS Matrix için geçersiz ulaşım türü: ${mode}`);
  }

  if (typeof mockOrsMatrixFn === 'function') {
    return mockOrsMatrixFn({ mode, profile, locations });
  }

  if (env.mockExternalServices) {
    return buildDeterministicMockMatrix(locations, mode);
  }

  if (!env.orsApiKey) {
    throw new Error('ORS_API_KEY ortam değişkeni tanımlı değil.');
  }

  const baseUrl = env.orsApiBaseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/openrouteservice/v2/matrix/${profile}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: env.orsApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      locations,
      metrics: ['duration', 'distance'],
    }),
    signal: AbortSignal.timeout(SYSTEM_LIMITS.EXTERNAL_API_TIMEOUT_MS),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`ORS Matrix HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = await response.json();
  if (!Array.isArray(data?.durations) || !Array.isArray(data?.distances)) {
    throw new Error('ORS Matrix yanıtı beklenen durations/distances dizilerini içermiyor.');
  }

  return {
    durations: data.durations,
    distances: data.distances,
  };
}

/**
 * SRS §3.3.2 IF-02: OpenRouteService Directions API Çağrısı (FR-27 & FR-44)
 * - Taban adres: https://api.heigit.org
 * - Yol: POST /openrouteservice/v2/directions/{profil}/geojson
 * - Koordinat sırası: [boylam, enlem]
 * - Zaman aşımı: 5 saniye (NFR-14)
 */
export async function fetchOrsDirections({ mode, from, to }) {
  const effectiveMode = mode === TRANSPORT_MODES.TRANSIT ? TRANSPORT_MODES.WALKING : mode;
  const profile = ORS_PROFILES[effectiveMode];
  if (!profile) {
    throw new Error(`ORS Directions için geçersiz ulaşım türü: ${mode}`);
  }

  // [boylam, enlem]
  const coordinates = [
    [Number(from.longitude), Number(from.latitude)],
    [Number(to.longitude), Number(to.latitude)],
  ];

  if (typeof mockOrsDirectionsFn === 'function') {
    return mockOrsDirectionsFn({ mode: effectiveMode, profile, coordinates });
  }

  if (env.mockExternalServices) {
    const midLng = (coordinates[0][0] + coordinates[1][0]) / 2;
    const midLat = (coordinates[0][1] + coordinates[1][1]) / 2;
    const dLat = (coordinates[1][1] - coordinates[0][1]) * 111000;
    const dLng = (coordinates[1][0] - coordinates[0][0]) * 85000;
    const distanceMeters = Math.max(200, Math.round(Math.hypot(dLat, dLng) * 1.25));
    const speedKmh = effectiveMode === TRANSPORT_MODES.DRIVING ? 28 : effectiveMode === TRANSPORT_MODES.CYCLING ? 14 : 4.5;
    const durationSeconds = Math.max(60, Math.round((distanceMeters / 1000 / speedKmh) * 3600));
    return {
      geometry: {
        type: 'LineString',
        coordinates: [coordinates[0], [midLng, midLat], coordinates[1]],
      },
      durationSeconds,
      distanceMeters,
    };
  }

  if (!env.orsApiKey) {
    throw new Error('ORS_API_KEY ortam değişkeni tanımlı değil.');
  }

  const baseUrl = env.orsApiBaseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/openrouteservice/v2/directions/${profile}/geojson`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: env.orsApiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ coordinates }),
    signal: AbortSignal.timeout(SYSTEM_LIMITS.EXTERNAL_API_TIMEOUT_MS),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`ORS Directions HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = await response.json();
  const feature = data?.features?.[0];
  if (!feature?.geometry) {
    throw new Error('ORS Directions yanıtı yol geometrisi içermiyor.');
  }

  const summary = feature.properties?.summary || {};
  return {
    geometry: feature.geometry,
    durationSeconds: Math.round(Number(summary.duration || 0)),
    distanceMeters: Math.round(Number(summary.distance || 0)),
  };
}
