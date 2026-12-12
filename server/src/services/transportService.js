import {
  BUSINESS_RULES,
  CITIES,
  SYSTEM_LIMITS,
  TRANSPORT_MODES,
} from '@gezirota/shared/businessRules';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { ceilMinutesFromMs } from '@gezirota/shared/rounding';
import {
  BR10_AVERAGE_EXPLANATION,
  computeAverageTravelMinutes,
  computeRealTravelMinutes,
  isLongWalk,
  validateSpeedSettingInput,
} from '@gezirota/shared/venueValidation';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { fetchOrsMatrix } from './orsClient.js';

const MATRIX_MODES = Object.freeze([
  TRANSPORT_MODES.WALKING,
  TRANSPORT_MODES.DRIVING,
  TRANSPORT_MODES.CYCLING,
]);

// FR-24.2: Eşzamanlı yenileme isteklerini (city:mode) tek işlemde birleştirir
const inFlightSyncs = new Map();

/**
 * C4: ORS Matrix kotasını (500/gün, 40/dakika) Europe/Istanbul gününe göre kontrol eder ve tüketir.
 */
export async function checkAndConsumeOrsQuota(endpointType = 'matrix') {
  const current = now();
  const oneMinuteAgo = new Date(current.getTime() - 60 * 1000);
  const istanbulDay = toIstanbulDateKey(current);

  const [minuteRes, dayRes] = await Promise.all([
    query(
      `SELECT COUNT(*)::int AS count
       FROM ors_quota_usage
       WHERE called_at >= $1`,
      [oneMinuteAgo],
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM ors_quota_usage
       WHERE endpoint_type = $1
         AND (called_at AT TIME ZONE 'Europe/Istanbul')::date = $2::date`,
      [endpointType, istanbulDay],
    ),
  ]);

  const dailyLimit =
    endpointType === 'matrix'
      ? SYSTEM_LIMITS.ORS_MATRIX_DAILY_LIMIT
      : SYSTEM_LIMITS.ORS_DIRECTIONS_DAILY_LIMIT;

  if (minuteRes.rows[0].count >= SYSTEM_LIMITS.ORS_PER_MINUTE_LIMIT) {
    return { allowed: false, reason: 'Dakika başı ORS istek kotası (40/dk) dolu.' };
  }
  if (dayRes.rows[0].count >= dailyLimit) {
    return { allowed: false, reason: `Günlük ORS ${endpointType} kotası (${dailyLimit}/gün) dolu.` };
  }

  await query(
    `INSERT INTO ors_quota_usage (endpoint_type, called_at) VALUES ($1, $2)`,
    [endpointType, current],
  );
  return { allowed: true };
}

async function performCityModeSync(city, mode) {
  const current = now();

  const venuesRes = await query(
    `SELECT id, latitude, longitude
     FROM venues
     WHERE city = $1 AND status = 'active'
     ORDER BY id ASC`,
    [city],
  );

  const venues = venuesRes.rows;
  if (venues.length < 2) {
    await query(
      `INSERT INTO transport_sync_status (city, transport_mode, last_attempt_at, last_success_at, last_error)
       VALUES ($1, $2, $3, $3, NULL)
       ON CONFLICT (city, transport_mode)
       DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at,
                     last_success_at = EXCLUDED.last_success_at,
                     last_error = NULL`,
      [city, mode, current],
    );
    return { city, mode, updatedCount: 0, deferred: false };
  }

  const quota = await checkAndConsumeOrsQuota('matrix');
  if (!quota.allowed) {
    await query(
      `INSERT INTO transport_sync_status (city, transport_mode, last_attempt_at, last_error)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (city, transport_mode)
       DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at, last_error = EXCLUDED.last_error`,
      [city, mode, current, quota.reason],
    );
    return { city, mode, updatedCount: 0, deferred: true, reason: quota.reason };
  }

  // SRS §3.3.2: ORS koordinat sırası [boylam, enlem]
  const locations = venues.map((v) => [Number(v.longitude), Number(v.latitude)]);

  let matrix;
  try {
    matrix = await fetchOrsMatrix({ mode, locations });
  } catch (err) {
    // NFR-14 & FR-24.4: Hata günlüğe yazılır; başarısız çağrı eski kayıtları değiştirmez
    console.error(`[ORS Matrix Hatası] (${city} / ${mode}):`, err.message);
    await query(
      `INSERT INTO transport_sync_status (city, transport_mode, last_attempt_at, last_error)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (city, transport_mode)
       DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at, last_error = EXCLUDED.last_error`,
      [city, mode, current, err.message],
    );
    return { city, mode, updatedCount: 0, deferred: false, error: err.message };
  }

  // Kısmi yanıt desteği (FR-24.4): Geçerli çiftlerin tamamı kaydedilir
  const values = [];
  const params = [];
  let pIdx = 1;
  let updatedCount = 0;

  for (let i = 0; i < venues.length; i += 1) {
    for (let j = 0; j < venues.length; j += 1) {
      if (i === j) continue;
      const durationVal = matrix.durations?.[i]?.[j];
      const distanceVal = matrix.distances?.[i]?.[j];
      if (
        typeof durationVal === 'number' &&
        Number.isFinite(durationVal) &&
        durationVal >= 0 &&
        typeof distanceVal === 'number' &&
        Number.isFinite(distanceVal) &&
        distanceVal >= 0
      ) {
        values.push(
          `($${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, 'real', $${pIdx++})`,
        );
        params.push(
          city,
          venues[i].id,
          venues[j].id,
          mode,
          Math.round(durationVal),
          Math.round(distanceVal),
          current,
        );
        updatedCount += 1;
      }
    }
  }

  if (values.length > 0) {
    await query(
      `INSERT INTO travel_times (
         city, from_venue_id, to_venue_id, transport_mode,
         duration_seconds, distance_meters, source, fetched_at
       )
       VALUES ${values.join(', ')}
       ON CONFLICT (from_venue_id, to_venue_id, transport_mode)
       DO UPDATE SET
         duration_seconds = EXCLUDED.duration_seconds,
         distance_meters = EXCLUDED.distance_meters,
         source = 'real',
         fetched_at = EXCLUDED.fetched_at`,
      params,
    );

    // En az bir gerçek yol kaydı bulunan Aktif mekanlar "Hazır" olur (FR-24.4)
    await query(
      `UPDATE venues v
       SET transport_data_status = 'ready', updated_at = $1
       WHERE v.city = $2
         AND v.status = 'active'
         AND v.transport_data_status = 'pending'
         AND EXISTS (
           SELECT 1 FROM travel_times tt
           WHERE tt.from_venue_id = v.id OR tt.to_venue_id = v.id
         )`,
      [current, city],
    );
  }

  const partialWarning =
    updatedCount < venues.length * (venues.length - 1)
      ? `Kısmi yanıt: ${updatedCount}/${venues.length * (venues.length - 1)} çift kaydedildi.`
      : null;

  await query(
    `INSERT INTO transport_sync_status (city, transport_mode, last_attempt_at, last_success_at, last_error)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (city, transport_mode)
     DO UPDATE SET
       last_attempt_at = EXCLUDED.last_attempt_at,
       last_success_at = CASE WHEN $6 > 0 THEN EXCLUDED.last_success_at ELSE transport_sync_status.last_success_at END,
       last_error = EXCLUDED.last_error`,
    [city, mode, current, updatedCount > 0 ? current : null, partialWarning, updatedCount],
  );

  return { city, mode, updatedCount, deferred: false, error: partialWarning };
}

/**
 * FR-24 & FR-29.2: Bir şehir ve ulaşım türü için süre tablosunu yeniler.
 * - isManual=true ise aynı şehir+tür için 10 dakikada bir çalışabilir (FR-29.2).
 * - Eşzamanlı çağrılar tek işleme birleştirilir (FR-24.2).
 */
export async function refreshCityMode(city, mode, { isManual = false } = {}) {
  if (!CITIES.includes(city)) {
    throw new AppError(400, 'Geçerli bir şehir seçin.', { code: 'INVALID_CITY' });
  }
  if (!MATRIX_MODES.includes(mode)) {
    throw new AppError(400, 'Geçerli bir ulaşım türü seçin (Yürüyerek, Araçla, Bisikletle).', {
      code: 'INVALID_MODE',
    });
  }

  const current = now();

  if (isManual) {
    const statusRes = await query(
      `SELECT last_manual_trigger_at
       FROM transport_sync_status
       WHERE city = $1 AND transport_mode = $2`,
      [city, mode],
    );
    const lastManual = statusRes.rows[0]?.last_manual_trigger_at;
    if (lastManual) {
      const cooldownMs = SYSTEM_LIMITS.MANUAL_REFRESH_COOLDOWN_MINUTES * 60 * 1000;
      const elapsedMs = current.getTime() - new Date(lastManual).getTime();
      if (elapsedMs < cooldownMs) {
        const remainingMinutes = ceilMinutesFromMs(cooldownMs - elapsedMs);
        throw new AppError(
          429,
          `Bu şehir ve ulaşım türü için en fazla 10 dakikada bir güncelleme yapılabilir. Kalan süre: ${remainingMinutes} dakika.`,
          { code: 'REFRESH_COOLDOWN' },
        );
      }
    }

    await query(
      `INSERT INTO transport_sync_status (city, transport_mode, last_manual_trigger_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (city, transport_mode)
       DO UPDATE SET last_manual_trigger_at = EXCLUDED.last_manual_trigger_at`,
      [city, mode, current],
    );
  }

  const key = `${city}::${mode}`;
  if (inFlightSyncs.has(key)) {
    return inFlightSyncs.get(key);
  }

  const promise = performCityModeSync(city, mode).finally(() => {
    inFlightSyncs.delete(key);
  });
  inFlightSyncs.set(key, promise);
  return promise;
}

/**
 * Yeni mekan eklendiğinde veya konumu değiştiğinde o şehrin 3 zorunlu türünü günceller (FR-24.3).
 */
export async function refreshCityAllModes(city) {
  const results = [];
  for (const mode of MATRIX_MODES) {
    results.push(await refreshCityMode(city, mode, { isManual: false }));
  }
  return results;
}

/**
 * FR-24.4 / RR-07: "Ulaşım verisi bekleniyor" durumundaki aktif mekanlar için saatlik yeniden deneme.
 */
export async function retryPendingVenues() {
  const pendingCitiesRes = await query(
    `SELECT DISTINCT city
     FROM venues
     WHERE status = 'active' AND transport_data_status = 'pending'`,
  );

  const results = [];
  for (const row of pendingCitiesRes.rows) {
    const cityRes = await refreshCityAllModes(row.city);
    results.push(...cityRes);
  }
  return results;
}

async function getSpeedSettingsMap() {
  const res = await query(
    'SELECT transport_mode, speed_kmh, fixed_minutes, updated_at FROM transport_speed_settings',
  );
  const map = new Map();
  for (const row of res.rows) {
    map.set(row.transport_mode, {
      mode: row.transport_mode,
      speedKmh: Number(row.speed_kmh),
      fixedMinutes: Number(row.fixed_minutes),
      updatedAt: row.updated_at,
    });
  }
  return map;
}

/**
 * BR-10 öncelik sırasıyla (Araçla, Yürüyerek, Bisikletle; A->B yoksa B->A) gerçek yol mesafesini bulur.
 */
async function findRoadDistanceMeters(fromVenueId, toVenueId) {
  const res = await query(
    `SELECT from_venue_id, to_venue_id, transport_mode, distance_meters
     FROM travel_times
     WHERE (from_venue_id = $1 AND to_venue_id = $2)
        OR (from_venue_id = $2 AND to_venue_id = $1)`,
    [fromVenueId, toVenueId],
  );

  if (res.rowCount === 0) return null;

  for (const preferredMode of BUSINESS_RULES.BR10_DISTANCE_FALLBACK_PRIORITY) {
    const forward = res.rows.find(
      (r) =>
        Number(r.from_venue_id) === Number(fromVenueId) &&
        Number(r.to_venue_id) === Number(toVenueId) &&
        r.transport_mode === preferredMode,
    );
    if (forward) return Number(forward.distance_meters);

    const reverse = res.rows.find(
      (r) =>
        Number(r.from_venue_id) === Number(toVenueId) &&
        Number(r.to_venue_id) === Number(fromVenueId) &&
        r.transport_mode === preferredMode,
    );
    if (reverse) return Number(reverse.distance_meters);
  }

  return null;
}

async function computeModeOption(fromVenueId, toVenueId, mode, speedMap) {
  if (mode === TRANSPORT_MODES.TRANSIT) {
    const roadDistance = await findRoadDistanceMeters(fromVenueId, toVenueId);
    if (roadDistance === null) return null;
    const setting = speedMap.get(TRANSPORT_MODES.TRANSIT) || BUSINESS_RULES.BR10_DEFAULTS.transit;
    const calc = computeAverageTravelMinutes(roadDistance, setting.speedKmh, setting.fixedMinutes);
    return {
      mode,
      available: true,
      source: 'average',
      isApproximate: true,
      explanation: BR10_AVERAGE_EXPLANATION,
      distanceMeters: roadDistance,
      distanceKm: Math.round((roadDistance / 1000) * 10) / 10,
      parkingMinutes: 0,
      fixedMinutes: calc.fixedMinutes,
      durationMinutes: calc.totalMinutes,
    };
  }

  const realRes = await query(
    `SELECT duration_seconds, distance_meters
     FROM travel_times
     WHERE from_venue_id = $1 AND to_venue_id = $2 AND transport_mode = $3`,
    [fromVenueId, toVenueId, mode],
  );

  if (realRes.rowCount > 0) {
    const { duration_seconds: sec, distance_meters: dist } = realRes.rows[0];
    const calc = computeRealTravelMinutes(sec, mode);
    return {
      mode,
      available: true,
      source: 'real',
      isApproximate: false,
      explanation: null,
      distanceMeters: Number(dist),
      distanceKm: Math.round((Number(dist) / 1000) * 10) / 10,
      parkingMinutes: calc.parkingMinutes,
      fixedMinutes: calc.parkingMinutes,
      durationMinutes: calc.totalMinutes,
    };
  }

  const roadDistance = await findRoadDistanceMeters(fromVenueId, toVenueId);
  if (roadDistance === null) return null;

  const setting = speedMap.get(mode) || BUSINESS_RULES.BR10_DEFAULTS[mode];
  const calc = computeAverageTravelMinutes(roadDistance, setting.speedKmh, setting.fixedMinutes);
  return {
    mode,
    available: true,
    source: 'average',
    isApproximate: true,
    explanation: BR10_AVERAGE_EXPLANATION,
    distanceMeters: roadDistance,
    distanceKm: Math.round((roadDistance / 1000) * 10) / 10,
    parkingMinutes: mode === TRANSPORT_MODES.DRIVING ? calc.fixedMinutes : 0,
    fixedMinutes: calc.fixedMinutes,
    durationMinutes: calc.totalMinutes,
  };
}

/**
 * FR-25, FR-28, BR-08, BR-09, BR-10: İki mekan arasındaki geçiş süresini belirler.
 */
export async function getTransitionDuration({ fromVenueId, toVenueId, mode }) {
  const fromId = Number(fromVenueId);
  const toId = Number(toVenueId);
  if (!Number.isInteger(fromId) || !Number.isInteger(toId) || fromId <= 0 || toId <= 0) {
    throw new AppError(400, 'Geçerli başlangıç ve bitiş mekanı seçilmelidir.', {
      code: 'INVALID_VENUE_IDS',
    });
  }
  if (fromId === toId) {
    throw new AppError(400, 'Aynı mekanın ardışık iki ziyareti olamaz.', {
      code: 'SAME_VENUE_TRANSITION',
    });
  }

  const validModes = Object.values(TRANSPORT_MODES);
  if (!validModes.includes(mode)) {
    throw new AppError(400, 'Geçersiz ulaşım türü.', { code: 'INVALID_MODE' });
  }
  if (mode === TRANSPORT_MODES.TRANSIT && !env.features.transit) {
    throw new AppError(400, 'Toplu taşıma özelliği şu an kapalı.', { code: 'TRANSIT_DISABLED' });
  }

  const speedMap = await getSpeedSettingsMap();
  const primary = await computeModeOption(fromId, toId, mode, speedMap);

  if (!primary) {
    return {
      available: false,
      fromVenueId: fromId,
      toVenueId: toId,
      mode,
      code: 'NO_ROAD_DATA',
      reason: 'Yol verisi yok',
    };
  }

  // BR-08: Yürüyüş 30 dakikayı aşarsa araç (ve etkinse toplu taşıma) önerisi ekle
  let longWalkSuggestion = null;
  if (mode === TRANSPORT_MODES.WALKING && isLongWalk(primary.durationMinutes)) {
    const drivingOpt = await computeModeOption(fromId, toId, TRANSPORT_MODES.DRIVING, speedMap);
    const transitOpt = env.features.transit
      ? await computeModeOption(fromId, toId, TRANSPORT_MODES.TRANSIT, speedMap)
      : null;

    if (drivingOpt || transitOpt) {
      longWalkSuggestion = {
        walkingMinutes: primary.durationMinutes,
        drivingMinutes: drivingOpt ? drivingOpt.durationMinutes : null,
        transitMinutes: transitOpt ? transitOpt.durationMinutes : null,
      };
    }
  }

  return {
    ...primary,
    fromVenueId: fromId,
    toVenueId: toId,
    longWalkSuggestion,
  };
}

/**
 * FR-29.1: Yönetici Ulaşım Verisi Durumu ekranı verisi.
 */
export async function getTransportStatus() {
  const [venuesRes, countsRes, syncRes, pendingRes] = await Promise.all([
    query(
      `SELECT city, COUNT(*)::int AS active_count
       FROM venues
       WHERE status = 'active'
       GROUP BY city`,
    ),
    query(
      `SELECT tt.city, tt.transport_mode, COUNT(*)::int AS real_count
       FROM travel_times tt
       INNER JOIN venues v1 ON v1.id = tt.from_venue_id AND v1.status = 'active'
       INNER JOIN venues v2 ON v2.id = tt.to_venue_id AND v2.status = 'active'
       GROUP BY tt.city, tt.transport_mode`,
    ),
    query(
      `SELECT city, transport_mode, last_success_at, last_attempt_at, last_manual_trigger_at, last_error
       FROM transport_sync_status`,
    ),
    query(
      `SELECT id, name, city, category, created_at
       FROM venues
       WHERE status = 'active' AND transport_data_status = 'pending'
       ORDER BY city ASC, name ASC`,
    ),
  ]);

  const activeByCity = new Map(venuesRes.rows.map((r) => [r.city, r.active_count]));
  const realCountMap = new Map(
    countsRes.rows.map((r) => [`${r.city}::${r.transport_mode}`, r.real_count]),
  );
  const syncMap = new Map(syncRes.rows.map((r) => [`${r.city}::${r.transport_mode}`, r]));

  const rows = [];
  let grandTotalPairs = 0;
  let grandRealPairs = 0;

  for (const city of CITIES) {
    const activeCount = activeByCity.get(city) || 0;
    const totalPairs = activeCount > 1 ? activeCount * (activeCount - 1) : 0;

    for (const mode of MATRIX_MODES) {
      const key = `${city}::${mode}`;
      const realCount = realCountMap.get(key) || 0;
      const missingCount = Math.max(0, totalPairs - realCount);
      const sync = syncMap.get(key);

      grandTotalPairs += totalPairs;
      grandRealPairs += realCount;

      rows.push({
        city,
        mode,
        activeVenueCount: activeCount,
        totalPairs,
        realCount,
        missingCount,
        lastSuccessAt: sync?.last_success_at || null,
        lastAttemptAt: sync?.last_attempt_at || null,
        lastManualTriggerAt: sync?.last_manual_trigger_at || null,
        lastError: sync?.last_error || null,
      });
    }
  }

  return {
    rows,
    summary: {
      totalPairs: grandTotalPairs,
      realCount: grandRealPairs,
      ratio: grandTotalPairs > 0 ? grandRealPairs / grandTotalPairs : 1,
    },
    pendingVenues: pendingRes.rows.map((v) => ({
      id: Number(v.id),
      name: v.name,
      city: v.city,
      category: v.category,
      createdAt: v.created_at,
    })),
  };
}

/**
 * FR-29.3: Ortalama hız ve sabit pay ayarlarını listeler.
 */
export async function getSpeedSettings() {
  const settings = await getSpeedSettingsMap();
  return Object.values(TRANSPORT_MODES).map((mode) => {
    const current = settings.get(mode) || {
      mode,
      ...BUSINESS_RULES.BR10_DEFAULTS[mode],
      updatedAt: null,
    };
    return {
      ...current,
      range: BUSINESS_RULES.BR10_ADMIN_RANGES[mode],
    };
  });
}

/**
 * FR-29.3 & RR-24: Ortalama hız ayarını günceller.
 */
export async function updateSpeedSetting(mode, { speedKmh, fixedMinutes }) {
  const validation = validateSpeedSettingInput(mode, { speedKmh, fixedMinutes });
  if (!validation.valid) {
    throw new AppError(400, 'Lütfen geçerli hız ve sabit pay değerleri girin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const current = now();
  const res = await query(
    `INSERT INTO transport_speed_settings (transport_mode, speed_kmh, fixed_minutes, updated_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (transport_mode)
     DO UPDATE SET
       speed_kmh = EXCLUDED.speed_kmh,
       fixed_minutes = EXCLUDED.fixed_minutes,
       updated_at = EXCLUDED.updated_at
     RETURNING transport_mode, speed_kmh, fixed_minutes, updated_at`,
    [mode, validation.sanitized.speedKmh, validation.sanitized.fixedMinutes, current],
  );

  const row = res.rows[0];
  return {
    mode: row.transport_mode,
    speedKmh: Number(row.speed_kmh),
    fixedMinutes: Number(row.fixed_minutes),
    updatedAt: row.updated_at,
    range: BUSINESS_RULES.BR10_ADMIN_RANGES[mode],
  };
}
