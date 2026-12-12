import {
  BUSINESS_RULES,
  CITIES,
  SYSTEM_LIMITS,
  TRANSPORT_MODES,
  TRIP_STATUSES,
  VENUE_CATEGORIES,
} from '@gezirota/shared/businessRules';
import { computeTripBudget } from '@gezirota/shared/budgetCalculator';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { roundRating } from '@gezirota/shared/rounding';
import {
  computeResolutionsForDay,
  generateAutoRoute,
  scheduleDay,
} from '@gezirota/shared/routePlanner';
import {
  diffIsoDays,
  listIsoDates,
  validateDayTimeWindow,
  validateTripInput,
} from '@gezirota/shared/tripValidation';
import {
  BR10_AVERAGE_EXPLANATION,
  checkVisitConstraints,
  computeAverageTravelMinutes,
  computeRealTravelMinutes,
  getDayKeyFromIsoDate,
  isDateInSeason,
  isLongWalk,
} from '@gezirota/shared/venueValidation';
import { env } from '../config/env.js';
import { query, withTransaction } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { createNotification } from './notificationService.js';

export function toIsoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return toIstanbulDateKey(value);
  return String(value).slice(0, 10);
}

export function formatVenueRow(row) {
  return {
    id: Number(row.id),
    name: row.name,
    city: row.city,
    category: row.category,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    openingHours: row.opening_hours,
    defaultVisitMinutes: Number(row.default_visit_minutes),
    ticketPriceTl: Number(row.ticket_price_tl),
    seasonStart: row.season_start,
    seasonEnd: row.season_end,
    specialTimeStart: row.special_time_start,
    specialTimeEnd: row.special_time_end,
    status: row.status,
    transportDataStatus: row.transport_data_status,
  };
}

/**
 * Şehir için travel_times ve transport_speed_settings verilerini tek seferde yükleyip
 * senkron getTransition(fromId, toId, mode) çözücüsü döndürür (NFR-01/NFR-03 hızı).
 */
export async function buildTransitionResolver(city) {
  const [timesRes, speedsRes] = await Promise.all([
    query(
      `SELECT from_venue_id, to_venue_id, transport_mode, duration_seconds, distance_meters
       FROM travel_times
       WHERE city = $1`,
      [city],
    ),
    query('SELECT transport_mode, speed_kmh, fixed_minutes FROM transport_speed_settings'),
  ]);

  const realMap = new Map();
  const pairDistanceMap = new Map();

  for (const r of timesRes.rows) {
    const f = Number(r.from_venue_id);
    const t = Number(r.to_venue_id);
    const key = `${f}:${t}:${r.transport_mode}`;
    realMap.set(key, {
      durationSeconds: Number(r.duration_seconds),
      distanceMeters: Number(r.distance_meters),
    });

    const pairKey = `${f}:${t}`;
    if (!pairDistanceMap.has(pairKey)) {
      pairDistanceMap.set(pairKey, {});
    }
    pairDistanceMap.get(pairKey)[r.transport_mode] = Number(r.distance_meters);
  }

  const speedMap = new Map();
  for (const s of speedsRes.rows) {
    speedMap.set(s.transport_mode, {
      speedKmh: Number(s.speed_kmh),
      fixedMinutes: Number(s.fixed_minutes),
    });
  }

  const findRoadDistance = (fromId, toId) => {
    const forward = pairDistanceMap.get(`${fromId}:${toId}`);
    const reverse = pairDistanceMap.get(`${toId}:${fromId}`);
    for (const mode of BUSINESS_RULES.BR10_DISTANCE_FALLBACK_PRIORITY) {
      if (forward && forward[mode] !== undefined) return forward[mode];
      if (reverse && reverse[mode] !== undefined) return reverse[mode];
    }
    return null;
  };

  const resolveSingle = (fromId, toId, mode) => {
    if (mode === TRANSPORT_MODES.TRANSIT) {
      if (!env.features.transit) return null;
      const dist = findRoadDistance(fromId, toId);
      if (dist === null) return null;
      const setting = speedMap.get(TRANSPORT_MODES.TRANSIT) || BUSINESS_RULES.BR10_DEFAULTS.transit;
      const calc = computeAverageTravelMinutes(dist, setting.speedKmh, setting.fixedMinutes);
      return {
        available: true,
        mode,
        source: 'average',
        isApproximate: true,
        explanation: BR10_AVERAGE_EXPLANATION,
        distanceMeters: dist,
        parkingMinutes: 0,
        durationMinutes: calc.totalMinutes,
      };
    }

    const real = realMap.get(`${fromId}:${toId}:${mode}`);
    if (real) {
      const calc = computeRealTravelMinutes(real.durationSeconds, mode);
      return {
        available: true,
        mode,
        source: 'real',
        isApproximate: false,
        explanation: null,
        distanceMeters: real.distanceMeters,
        parkingMinutes: calc.parkingMinutes,
        durationMinutes: calc.totalMinutes,
      };
    }

    const dist = findRoadDistance(fromId, toId);
    if (dist === null) return null;
    const setting = speedMap.get(mode) || BUSINESS_RULES.BR10_DEFAULTS[mode];
    const calc = computeAverageTravelMinutes(dist, setting.speedKmh, setting.fixedMinutes);
    return {
      available: true,
      mode,
      source: 'average',
      isApproximate: true,
      explanation: BR10_AVERAGE_EXPLANATION,
      distanceMeters: dist,
      parkingMinutes: mode === TRANSPORT_MODES.DRIVING ? calc.fixedMinutes : 0,
      durationMinutes: calc.totalMinutes,
    };
  };

  return (fromId, toId, mode) => {
    const primary = resolveSingle(fromId, toId, mode);
    if (!primary) {
      return { available: false, reason: 'Yol verisi yok', code: 'NO_ROAD_DATA' };
    }
    let longWalkSuggestion = null;
    if (mode === TRANSPORT_MODES.WALKING && isLongWalk(primary.durationMinutes)) {
      const drivingOpt = resolveSingle(fromId, toId, TRANSPORT_MODES.DRIVING);
      const transitOpt = env.features.transit
        ? resolveSingle(fromId, toId, TRANSPORT_MODES.TRANSIT)
        : null;
      if (drivingOpt || transitOpt) {
        longWalkSuggestion = {
          walkingMinutes: primary.durationMinutes,
          drivingMinutes: drivingOpt ? drivingOpt.durationMinutes : null,
          transitMinutes: transitOpt ? transitOpt.durationMinutes : null,
        };
      }
    }
    return { ...primary, longWalkSuggestion };
  };
}

export async function notifyTripMembers(tripId, ownerId, { type, message }) {
  const membersRes = await query(
    `SELECT user_id FROM trip_people
     WHERE trip_id = $1 AND user_id IS NOT NULL AND user_id <> $2`,
    [tripId, ownerId],
  );
  for (const row of membersRes.rows) {
    await createNotification({
      userId: Number(row.user_id),
      type,
      message,
      link: `/gezilerim/${tripId}/plan`,
      tripId,
    });
  }
}

async function expirePendingJoinRequests(clientOrQueryFn, tripId, tripName) {
  const res = await clientOrQueryFn(
    `UPDATE join_requests
     SET status = 'expired', decided_at = $1
     WHERE trip_id = $2 AND status = 'pending'
     RETURNING sender_id`,
    [now(), tripId],
  );
  for (const row of res.rows) {
    await createNotification({
      userId: Number(row.sender_id),
      type: NOTIFICATION_TYPES.JOIN_REQUEST_DECIDED,
      message: `"${tripName}" gezisi başladığı veya iptal edildiği için katılma isteğinizin süresi doldu.`,
      link: '/profil',
      tripId,
    });
  }
}

/**
 * Bir gezinin kayıtlı günlerini ve ziyaretlerini yükleyip tüm günleri zamanlar ve veritabanına yazar.
 */
export async function persistScheduledDays(tripId, client = null) {
  const dbQuery = client ? (sql, params) => client.query(sql, params) : query;

  const tripRes = await dbQuery('SELECT * FROM trips WHERE id = $1', [tripId]);
  if (tripRes.rowCount === 0) {
    throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  }
  const trip = tripRes.rows[0];

  const [daysRes, eventsRes, listRes] = await Promise.all([
    dbQuery('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [tripId]),
    dbQuery(
      `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
              v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
              v.season_start, v.season_end, v.special_time_start, v.special_time_end,
              v.status, v.transport_data_status
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1
       ORDER BY pe.day_index ASC, pe.event_order ASC`,
      [tripId],
    ),
    dbQuery('SELECT id, venue_id FROM trip_list_items WHERE trip_id = $1', [tripId]),
  ]);

  const listByVenue = new Map(listRes.rows.map((r) => [Number(r.venue_id), Number(r.id)]));
  const getTransition = await buildTransitionResolver(trip.city);

  const visitsByDay = new Map();
  const transitionsByDayVenue = new Map();

  for (const ev of eventsRes.rows) {
    if (ev.event_type === 'transition' && ev.venue_id) {
      transitionsByDayVenue.set(`${ev.day_index}:${ev.venue_id}`, {
        mode: ev.transport_mode,
        isModeOverridden: Boolean(ev.is_mode_overridden),
      });
    } else if (ev.event_type === 'visit' && ev.venue_id) {
      if (!visitsByDay.has(ev.day_index)) visitsByDay.set(ev.day_index, []);
      visitsByDay.get(ev.day_index).push({
        venue: formatVenueRow({ ...ev, id: ev.venue_id }),
        visitMinutes: Number(ev.visit_minutes || ev.default_visit_minutes),
        visitStatus: ev.visit_status || 'pending',
        listItemId: listByVenue.get(Number(ev.venue_id)) ?? null,
      });
    }
  }

  // Geçiş türlerini ilgili ziyarete bağla
  for (const [dIdx, visits] of visitsByDay.entries()) {
    for (const v of visits) {
      const tr = transitionsByDayVenue.get(`${dIdx}:${v.venue.id}`);
      if (tr) {
        v.transitionModeOverride = tr.mode;
        v.isModeOverridden = tr.isModeOverridden;
      }
    }
  }

  await dbQuery('DELETE FROM plan_events WHERE trip_id = $1', [tripId]);

  const placedVenueIds = new Set();

  for (const dayRow of daysRes.rows) {
    const visits = visitsByDay.get(dayRow.day_index) || [];
    const startTime = dayRow.custom_start_time || trip.daily_start_time;
    const endTime = dayRow.custom_end_time || trip.daily_end_time;
    const lunchConfig = {
      enabled: dayRow.lunch_enabled,
      durationMinutes: dayRow.lunch_duration_minutes,
    };

    const schedule = scheduleDay({
      dayIndex: dayRow.day_index,
      isoDate: toIsoDate(dayRow.trip_date),
      startTime,
      endTime,
      visits,
      defaultTransportMode: trip.transport_mode,
      lunchConfig,
      getTransition,
    });

    await dbQuery(
      `UPDATE trip_days
       SET is_valid = $1, validation_issues = $2::jsonb, warnings = $3::jsonb
       WHERE id = $4`,
      [
        schedule.isValid,
        JSON.stringify(schedule.issues),
        JSON.stringify(schedule.warnings),
        dayRow.id,
      ],
    );

    for (const ev of schedule.events) {
      if (ev.eventType === 'visit' && ev.venueId) {
        placedVenueIds.add(ev.venueId);
      }
      await dbQuery(
        `INSERT INTO plan_events (
           trip_id, day_index, event_order, event_type, start_time, end_time,
           venue_id, visit_minutes, visit_status, transport_mode,
           duration_minutes, distance_meters, source, is_mode_overridden
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          tripId,
          dayRow.day_index,
          ev.eventOrder,
          ev.eventType,
          ev.startTime,
          ev.endTime,
          ev.venueId ?? null,
          ev.visitMinutes ?? null,
          ev.visitStatus || 'pending',
          ev.transportMode ?? null,
          ev.durationMinutes ?? null,
          ev.distanceMeters ?? null,
          ev.source ?? null,
          Boolean(ev.isModeOverridden),
        ],
      );
    }
  }

  // trip_list_items is_placed güncelle
  const placedArr = Array.from(placedVenueIds);
  await dbQuery(
    `UPDATE trip_list_items
     SET is_placed = CASE WHEN venue_id = ANY($2::bigint[]) THEN TRUE ELSE FALSE END,
         unplaced_reason = CASE WHEN venue_id = ANY($2::bigint[]) THEN NULL ELSE unplaced_reason END
     WHERE trip_id = $1`,
    [tripId, placedArr],
  );
}

/**
 * FR-22: Gezilerim ekranı (Aktif: başlangıç artan, Geçmiş: başlangıç azalan).
 */
export async function listUserTrips(userId) {
  const res = await query(
    `SELECT DISTINCT
       t.id, t.owner_id, t.name, t.city, t.start_date, t.end_date,
       t.daily_start_time, t.daily_end_time, t.transport_mode,
       t.status, t.visibility,
       CASE WHEN t.owner_id = $1 THEN 'owner' ELSE 'member' END AS user_role,
       (SELECT COUNT(*)::int FROM trip_people tp2 WHERE tp2.trip_id = t.id) AS people_count
     FROM trips t
     LEFT JOIN trip_people tp ON tp.trip_id = t.id AND tp.user_id = $1
     WHERE t.owner_id = $1 OR tp.user_id = $1`,
    [userId],
  );

  const active = [];
  const past = [];

  for (const row of res.rows) {
    const item = {
      id: Number(row.id),
      name: row.name,
      city: row.city,
      startDate: toIsoDate(row.start_date),
      endDate: toIsoDate(row.end_date),
      dailyStartTime: row.daily_start_time,
      dailyEndTime: row.daily_end_time,
      transportMode: row.transport_mode,
      status: row.status,
      visibility: row.visibility,
      userRole: row.user_role,
      peopleCount: Number(row.people_count || 1),
    };
    if ([TRIP_STATUSES.DRAFT, TRIP_STATUSES.PLANNED, TRIP_STATUSES.IN_PROGRESS].includes(item.status)) {
      active.push(item);
    } else {
      past.push(item);
    }
  }

  active.sort((a, b) => a.startDate.localeCompare(b.startDate));
  past.sort((a, b) => b.startDate.localeCompare(a.startDate));

  return { active, past };
}

/**
 * FR-12: Yeni gezi oluşturma (Taslak).
 */
export async function createTrip(userId, payload) {
  const activeCountRes = await query(
    `SELECT COUNT(*)::int AS cnt
     FROM trips
     WHERE owner_id = $1 AND status IN ('draft', 'planned', 'in_progress')`,
    [userId],
  );
  if (activeCountRes.rows[0].cnt >= BUSINESS_RULES.BR19_MAX_ACTIVE_OWNED_TRIPS) {
    throw new AppError(400, 'En fazla 10 aktif geziniz olabilir.', {
      code: 'MAX_ACTIVE_TRIPS',
    });
  }

  const todayIso = toIstanbulDateKey(now());
  const validation = validateTripInput(payload, {
    todayIso,
    isUpdate: false,
    transitEnabled: env.features.transit,
    existingMembersCount: 0,
  });

  if (!validation.valid) {
    throw new AppError(400, 'Lütfen gezi bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;
  const isoDates = listIsoDates(s.startDate, s.endDate);

  const tripId = await withTransaction(async (client) => {
    const tripRes = await client.query(
      `INSERT INTO trips (
         owner_id, name, city, start_date, end_date,
         daily_start_time, daily_end_time, transport_mode,
         budget_tl, status, visibility, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', 'private', $10)
       RETURNING id`,
      [
        userId,
        s.name,
        s.city,
        s.startDate,
        s.endDate,
        s.dailyStartTime,
        s.dailyEndTime,
        s.transportMode,
        s.budgetTl,
        now(),
      ],
    );
    const createdId = Number(tripRes.rows[0].id);

    await client.query(
      `INSERT INTO trip_people (trip_id, user_id, age_group, is_student, role)
       VALUES ($1, $2, $3, $4, 'owner')`,
      [createdId, userId, s.ownerAgeGroup, s.ownerIsStudent],
    );

    for (const guest of s.guests) {
      await client.query(
        `INSERT INTO trip_people (trip_id, user_id, label, age_group, is_student, role)
         VALUES ($1, NULL, $2, $3, $4, 'guest')`,
        [createdId, guest.label, guest.ageGroup, guest.isStudent],
      );
    }

    for (let i = 0; i < isoDates.length; i += 1) {
      await client.query(
        `INSERT INTO trip_days (trip_id, day_index, trip_date, is_valid)
         VALUES ($1, $2, $3, TRUE)`,
        [createdId, i + 1, isoDates[i]],
      );
    }

    return createdId;
  });

  return getTripPlan(tripId, userId, true);
}

/**
 * FR-12.5 – FR-12.8: Gezi bilgilerini düzenleme (yalnız Taslak durumunda).
 */
export async function updateTrip(tripId, userId, payload) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) {
    throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  }
  const existing = tripRes.rows[0];

  if (existing.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Planlanmış veya başlamış geziyi düzenlemek için önce düzenlemeye açın.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  if (payload?.city !== undefined && String(payload.city).trim() !== existing.city) {
    throw new AppError(400, 'Gezi oluşturulduktan sonra şehir değiştirilemez.', {
      code: 'CITY_IMMUTABLE',
      fieldErrors: { city: 'Şehir değiştirilemez.' },
    });
  }

  const membersRes = await query(
    `SELECT COUNT(*)::int AS cnt FROM trip_people WHERE trip_id = $1 AND role = 'member'`,
    [id],
  );
  const existingMembersCount = membersRes.rows[0].cnt;

  const todayIso = toIstanbulDateKey(now());
  const validation = validateTripInput(
    { ...payload, city: existing.city },
    {
      todayIso,
      isUpdate: true,
      transitEnabled: env.features.transit,
      existingMembersCount,
    },
  );

  if (!validation.valid) {
    throw new AppError(400, 'Lütfen gezi bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;
  const newDates = listIsoDates(s.startDate, s.endDate);
  const newDayCount = newDates.length;

  const [daysRes, listRes] = await Promise.all([
    query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [id]),
    query('SELECT * FROM trip_list_items WHERE trip_id = $1', [id]),
  ]);

  const oldDayCount = daysRes.rowCount;
  const maxAllowedList = newDayCount * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER;

  // FR-12.6: Tarih kısaltılırken liste yeni gün * 8 sınırını aşıyorsa kaydedilmez
  if (newDayCount < oldDayCount && listRes.rowCount > maxAllowedList) {
    const excess = listRes.rowCount - maxAllowedList;
    throw new AppError(
      400,
      `Tarih aralığı kısaltıldığında gezi listesi en fazla ${maxAllowedList} mekan içerebilir. Lütfen önce ${excess} mekan çıkarın.`,
      { code: 'LIST_EXCEEDS_NEW_LIMIT' },
    );
  }

  if (newDayCount < oldDayCount) {
    const affectedRes = await query(
      `SELECT COUNT(*)::int AS cnt
       FROM plan_events
       WHERE trip_id = $1 AND day_index > $2 AND event_type = 'visit'`,
      [id, newDayCount],
    );
    const affectedVisits = affectedRes.rows[0].cnt;
    if (affectedVisits > 0 && !payload.confirmDateShorten) {
      return {
        requiresConfirmation: true,
        affectedVisitsCount: affectedVisits,
        message: `Tarih aralığını kısalttığınızda kaldırılan günlerdeki ${affectedVisits} ziyaret plandan çıkarılacak ve listede "Yerleştirilmemiş" olarak kalacak. Onaylıyor musunuz?`,
      };
    }
  }

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE trips
       SET name = $1, start_date = $2, end_date = $3,
           daily_start_time = $4, daily_end_time = $5,
           transport_mode = $6, budget_tl = $7
       WHERE id = $8`,
      [
        s.name,
        s.startDate,
        s.endDate,
        s.dailyStartTime,
        s.dailyEndTime,
        s.transportMode,
        s.budgetTl,
        id,
      ],
    );

    // Sahip bilgilerini ve hesapsız kişileri güncelle (üyeler korunur)
    await client.query(
      `UPDATE trip_people
       SET age_group = $1, is_student = $2
       WHERE trip_id = $3 AND role = 'owner'`,
      [s.ownerAgeGroup, s.ownerIsStudent, id],
    );

    await client.query(`DELETE FROM trip_people WHERE trip_id = $1 AND role = 'guest'`, [id]);
    for (const guest of s.guests) {
      await client.query(
        `INSERT INTO trip_people (trip_id, user_id, label, age_group, is_student, role)
         VALUES ($1, NULL, $2, $3, $4, 'guest')`,
        [id, guest.label, guest.ageGroup, guest.isStudent],
      );
    }

    // Kaldırılan günlerin ziyaretlerini sil (listede Yerleştirilmemiş kalır)
    if (newDayCount < oldDayCount) {
      await client.query('DELETE FROM plan_events WHERE trip_id = $1 AND day_index > $2', [
        id,
        newDayCount,
      ]);
      await client.query('DELETE FROM trip_days WHERE trip_id = $1 AND day_index > $2', [
        id,
        newDayCount,
      ]);
    }

    for (let i = 0; i < newDates.length; i += 1) {
      const dayIndex = i + 1;
      if (dayIndex <= oldDayCount) {
        await client.query(
          `UPDATE trip_days SET trip_date = $1 WHERE trip_id = $2 AND day_index = $3`,
          [newDates[i], id, dayIndex],
        );
      } else {
        await client.query(
          `INSERT INTO trip_days (trip_id, day_index, trip_date, is_valid)
           VALUES ($1, $2, $3, TRUE)`,
          [id, dayIndex, newDates[i]],
        );
      }
    }

    await persistScheduledDays(id, client);
  });

  await notifyTripMembers(id, userId, {
    type: NOTIFICATION_TYPES.PLAN_UPDATED,
    message: `"${s.name}" gezi bilgileri ve planı güncellendi.`,
  });

  return getTripPlan(id, userId, true);
}

/**
 * Mekanı gezi günlerinden herhangi birinde ziyaret edilebilir mi diye denetler (FR-13.5).
 */
function checkVenueVisitabilityInTrip(venue, tripDays) {
  if (venue.status !== 'active') {
    return `${venue.name} şu an aktif olmadığı için eklenemez.`;
  }
  if (venue.transportDataStatus !== 'ready') {
    return `${venue.name} "Ulaşım verisi bekleniyor" durumunda olduğu için eklenemez.`;
  }

  let anySeasonMatch = false;
  let anyOpenDayMatch = false;

  for (const day of tripDays) {
    const isoDate = toIsoDate(day.trip_date);
    const inSeason = isDateInSeason(isoDate, venue.seasonStart, venue.seasonEnd);
    if (inSeason) anySeasonMatch = true;

    const dayKey = getDayKeyFromIsoDate(isoDate);
    const hours = venue.openingHours?.[dayKey];
    if (inSeason && hours && !hours.closed) {
      anyOpenDayMatch = true;
    }
  }

  if (!anySeasonMatch && venue.seasonStart && venue.seasonEnd) {
    return `${venue.name} gezi tarihlerinizde (mevsim: ${venue.seasonStart}–${venue.seasonEnd}) ziyaret edilemez.`;
  }
  if (!anyOpenDayMatch) {
    return `${venue.name} gezi tarihlerinizdeki tüm günlerde kapalı olduğu için ziyaret edilemez.`;
  }

  return null;
}

/**
 * FR-13: Gezi listesine mekan ekleme ("Ben seçeyim").
 */
export async function addVenueToTripList(tripId, venueId) {
  const id = Number(tripId);
  const vId = Number(venueId);

  const [tripRes, daysRes, listRes, venueRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [id]),
    query('SELECT * FROM trip_list_items WHERE trip_id = $1 ORDER BY position ASC', [id]),
    query('SELECT * FROM venues WHERE id = $1', [vId]),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Mekan listesi yalnızca Taslak durumundaki gezide düzenlenebilir.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  if (venueRes.rowCount === 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }
  const venue = formatVenueRow(venueRes.rows[0]);

  if (venue.city !== trip.city) {
    throw new AppError(400, 'Yalnızca gezinin şehrindeki mekanlar eklenebilir.', {
      code: 'CITY_MISMATCH',
    });
  }

  if (listRes.rows.some((r) => Number(r.venue_id) === vId)) {
    throw new AppError(409, 'Bu mekan gezi listenizde zaten mevcut.', {
      code: 'ALREADY_IN_LIST',
    });
  }

  const maxAllowed = daysRes.rowCount * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER;
  if (listRes.rowCount >= maxAllowed) {
    throw new AppError(400, `Bu gezi için en fazla ${maxAllowed} mekan seçebilirsiniz.`, {
      code: 'TRIP_LIST_FULL',
    });
  }

  const reason = checkVenueVisitabilityInTrip(venue, daysRes.rows);
  if (reason) {
    throw new AppError(400, reason, { code: 'VENUE_NOT_VISITABLE' });
  }

  const nextPosition =
    listRes.rows.length > 0 ? Math.max(...listRes.rows.map((r) => r.position)) + 1 : 1;

  await query(
    `INSERT INTO trip_list_items (trip_id, venue_id, position, is_placed)
     VALUES ($1, $2, $3, FALSE)`,
    [id, vId, nextPosition],
  );

  return getTripPlan(id, trip.owner_id, true);
}

/**
 * FR-13: Gezi listesinden mekan çıkarma.
 */
export async function removeVenueFromTripList(tripId, venueId) {
  const id = Number(tripId);
  const vId = Number(venueId);

  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Mekan listesi yalnızca Taslak durumundaki gezide düzenlenebilir.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  await withTransaction(async (client) => {
    await client.query(
      'DELETE FROM trip_list_items WHERE trip_id = $1 AND venue_id = $2',
      [id, vId],
    );
    const hasVisit = await client.query(
      `SELECT 1 FROM plan_events WHERE trip_id = $1 AND venue_id = $2 AND event_type = 'visit'`,
      [id, vId],
    );
    if (hasVisit.rowCount > 0) {
      await client.query('DELETE FROM plan_events WHERE trip_id = $1 AND venue_id = $2', [
        id,
        vId,
      ]);
      await persistScheduledDays(id, client);
    }
  });

  return getTripPlan(id, trip.owner_id, true);
}

/**
 * FR-14 & RR-20: Deterministik "Bana öner" mekan seçimi.
 */
export async function suggestVenuesForTrip(tripId, { categories = [] } = {}) {
  const id = Number(tripId);
  const selectedCategories = (Array.isArray(categories) ? categories : [])
    .map((c) => String(c).trim())
    .filter((c) => VENUE_CATEGORIES.includes(c));

  if (selectedCategories.length === 0) {
    throw new AppError(400, 'En az bir ilgi alanı seçmelisiniz.', {
      code: 'CATEGORIES_REQUIRED',
      fieldErrors: { categories: 'En az bir kategori seçin.' },
    });
  }

  const [tripRes, daysRes, listRes, candidatesRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [id]),
    query(
      `SELECT tli.*, v.default_visit_minutes
       FROM trip_list_items tli
       INNER JOIN venues v ON v.id = tli.venue_id
       WHERE tli.trip_id = $1
       ORDER BY tli.position ASC`,
      [id],
    ),
    query(
      `SELECT
         v.*,
         COALESCE(AVG(r.rating) FILTER (WHERE r.is_hidden = FALSE), NULL)::float AS raw_avg,
         COUNT(r.id) FILTER (WHERE r.is_hidden = FALSE)::int AS review_count
       FROM venues v
       LEFT JOIN reviews r ON r.venue_id = v.id
       WHERE v.city = (SELECT city FROM trips WHERE id = $1)
         AND v.status = 'active'
         AND v.transport_data_status = 'ready'
         AND v.category = ANY($2::text[])
       GROUP BY v.id`,
      [id, selectedCategories],
    ),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];
  if (trip.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Öneri yalnızca Taslak durumundaki gezide kullanılabilir.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  const existingIds = new Set(listRes.rows.map((r) => Number(r.venue_id)));

  // FR-14.2: Listede olmayan ve en az bir günde ziyaret edilebilir adaylar
  const candidates = candidatesRes.rows
    .map((row) => {
      const venue = formatVenueRow(row);
      const reviewCount = Number(row.review_count || 0);
      const ratingAvg = reviewCount > 0 && row.raw_avg !== null ? roundRating(row.raw_avg) : null;
      return { venue, ratingAvg, reviewCount };
    })
    .filter(
      (c) =>
        !existingIds.has(c.venue.id) &&
        checkVenueVisitabilityInTrip(c.venue, daysRes.rows) === null,
    );

  // FR-14.3: Puan azalan -> yorum sayısı azalan -> ad A-Z; puansızlar sonda ad A-Z
  candidates.sort((a, b) => {
    if (a.ratingAvg === null && b.ratingAvg !== null) return 1;
    if (a.ratingAvg !== null && b.ratingAvg === null) return -1;
    if (a.ratingAvg !== null && b.ratingAvg !== null && a.ratingAvg !== b.ratingAvg) {
      return b.ratingAvg - a.ratingAvg;
    }
    if (a.reviewCount !== b.reviewCount) {
      return b.reviewCount - a.reviewCount;
    }
    return a.venue.name.localeCompare(b.venue.name, 'tr');
  });

  if (candidates.length === 0) {
    throw new AppError(400, 'Seçtiğiniz ilgi alanlarında gezi tarihlerinize uygun mekan bulunamadı.', {
      code: 'NO_SUGGESTIONS',
    });
  }

  // FR-14.4 & Ek B.5: Günlük zaman aralıkları toplamının %60'ı veya gün * 8 mekan veya adaylar tükendi
  const totalDayMinutes = daysRes.rows.reduce((sum, d) => {
    const sMin = Number((d.custom_start_time || trip.daily_start_time).split(':')[0]) * 60 +
      Number((d.custom_start_time || trip.daily_start_time).split(':')[1]);
    const eMin = Number((d.custom_end_time || trip.daily_end_time).split(':')[0]) * 60 +
      Number((d.custom_end_time || trip.daily_end_time).split(':')[1]);
    return sum + (eMin - sMin);
  }, 0);

  const timeThresholdMinutes = totalDayMinutes * SYSTEM_LIMITS.SUGGEST_TIME_BUDGET_RATIO;
  const maxVenues = daysRes.rowCount * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER;

  let currentMinutes = listRes.rows.reduce((sum, r) => sum + Number(r.default_visit_minutes), 0);
  let currentCount = listRes.rowCount;
  let nextPosition =
    listRes.rows.length > 0 ? Math.max(...listRes.rows.map((r) => r.position)) + 1 : 1;

  const added = [];
  for (const cand of candidates) {
    if (currentCount >= maxVenues || currentMinutes >= timeThresholdMinutes) break;

    await query(
      `INSERT INTO trip_list_items (trip_id, venue_id, position, is_placed)
       VALUES ($1, $2, $3, FALSE)`,
      [id, cand.venue.id, nextPosition++],
    );

    currentMinutes += cand.venue.defaultVisitMinutes;
    currentCount += 1;
    added.push(cand.venue.name);
  }

  const plan = await getTripPlan(id, trip.owner_id, true);
  return { ...plan, suggestedAddedCount: added.length };
}

/**
 * FR-15: Otomatik rota oluşturma.
 */
export async function generateTripRoute(tripId, { confirmOverwrite = false } = {}) {
  const id = Number(tripId);

  const [tripRes, daysRes, listRes, existingEventsRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [id]),
    query(
      `SELECT tli.id AS list_item_id, tli.trip_id, tli.venue_id, tli.position, tli.is_placed, v.*
       FROM trip_list_items tli
       INNER JOIN venues v ON v.id = tli.venue_id
       WHERE tli.trip_id = $1
       ORDER BY tli.position ASC`,
      [id],
    ),
    query(`SELECT COUNT(*)::int AS cnt FROM plan_events WHERE trip_id = $1 AND event_type = 'visit'`, [id]),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Otomatik rota yalnızca Taslak durumundaki gezide oluşturulabilir.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  // RR-13: Liste boşsa rota oluşturulmaz
  if (listRes.rowCount === 0) {
    throw new AppError(400, 'Önce mekan seçin.', { code: 'EMPTY_TRIP_LIST' });
  }

  // FR-15.1: Eski plan varsa onay iste
  if (existingEventsRes.rows[0].cnt > 0 && !confirmOverwrite) {
    return {
      requiresConfirmation: true,
      message: 'Mevcut planınız ve yaptığınız düzenlemeler silinecek.',
    };
  }

  const getTransition = await buildTransitionResolver(trip.city);

  const daysInput = daysRes.rows.map((d) => ({
    dayIndex: d.day_index,
    isoDate: toIsoDate(d.trip_date),
    startTime: d.custom_start_time || trip.daily_start_time,
    endTime: d.custom_end_time || trip.daily_end_time,
    lunchConfig: {
      enabled: d.lunch_enabled,
      durationMinutes: d.lunch_duration_minutes,
    },
  }));

  const tripListVenues = listRes.rows.map((r) => ({
    listItemId: Number(r.list_item_id),
    position: Number(r.position),
    venue: formatVenueRow({ ...r, id: r.venue_id }),
  }));

  let routeResult;
  try {
    routeResult = generateAutoRoute({
      days: daysInput,
      tripListVenues,
      defaultTransportMode: trip.transport_mode,
      getTransition,
    });
  } catch (err) {
    // FR-15.1: Hesaplama hatasında eski plan korunur, hata günlüğe yazılır
    console.error(`[ROTA HATASI] Gezi ${id}:`, err.message);
    throw new AppError(500, 'Rota oluşturulamadı, lütfen tekrar deneyin.', {
      code: 'ROUTE_GENERATION_FAILED',
    });
  }

  await withTransaction(async (client) => {
    await client.query('DELETE FROM plan_events WHERE trip_id = $1', [id]);

    const placedIds = new Set();

    for (let i = 0; i < daysRes.rows.length; i += 1) {
      const dayRow = daysRes.rows[i];
      const schedule = routeResult.schedules[i];

      await client.query(
        `UPDATE trip_days
         SET is_valid = $1, validation_issues = $2::jsonb, warnings = $3::jsonb
         WHERE id = $4`,
        [
          schedule.isValid,
          JSON.stringify(schedule.issues),
          JSON.stringify(schedule.warnings),
          dayRow.id,
        ],
      );

      for (const ev of schedule.events) {
        if (ev.eventType === 'visit' && ev.venueId) {
          placedIds.add(ev.venueId);
        }
        await client.query(
          `INSERT INTO plan_events (
             trip_id, day_index, event_order, event_type, start_time, end_time,
             venue_id, visit_minutes, visit_status, transport_mode,
             duration_minutes, distance_meters, source, is_mode_overridden
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            id,
            dayRow.day_index,
            ev.eventOrder,
            ev.eventType,
            ev.startTime,
            ev.endTime,
            ev.venueId ?? null,
            ev.visitMinutes ?? null,
            ev.visitStatus || 'pending',
            ev.transportMode ?? null,
            ev.durationMinutes ?? null,
            ev.distanceMeters ?? null,
            ev.source ?? null,
            false,
          ],
        );
      }
    }

    const unplacedMap = new Map(routeResult.unplaced.map((u) => [u.venueId, u.reason]));
    for (const item of listRes.rows) {
      const vId = Number(item.venue_id);
      const isPlaced = placedIds.has(vId);
      await client.query(
        `UPDATE trip_list_items
         SET is_placed = $1, unplaced_reason = $2
         WHERE id = $3`,
        [isPlaced, isPlaced ? null : unplacedMap.get(vId) || 'Günlerde yer kalmadı', item.list_item_id],
      );
    }
  });

  return getTripPlan(id, trip.owner_id, true);
}

/**
 * FR-16, FR-18 & FR-30: Gezi planı çizelgesi, uygunluk göstergesi, çözüm düğmeleri ve bütçe/maliyet özeti.
 */
export async function getTripPlan(tripId, viewerUserId, isOwner) {
  const id = Number(tripId);

  const [tripRes, peopleRes, daysRes, listRes, eventsRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query(
      `SELECT tp.*, u.full_name
       FROM trip_people tp
       LEFT JOIN users u ON u.id = tp.user_id
       WHERE tp.trip_id = $1
       ORDER BY CASE tp.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, tp.id ASC`,
      [id],
    ),
    query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [id]),
    query(
      `SELECT tli.*, v.name, v.city, v.category, v.latitude, v.longitude,
              v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
              v.season_start, v.season_end, v.special_time_start, v.special_time_end,
              v.status, v.transport_data_status
       FROM trip_list_items tli
       INNER JOIN venues v ON v.id = tli.venue_id
       WHERE tli.trip_id = $1
       ORDER BY tli.position ASC`,
      [id],
    ),
    query(
      `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
              v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
              v.season_start, v.season_end, v.special_time_start, v.special_time_end,
              v.status, v.transport_data_status
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1
       ORDER BY pe.day_index ASC, pe.event_order ASC`,
      [id],
    ),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];
  const getTransition = await buildTransitionResolver(trip.city);

  const people = peopleRes.rows.map((p) => ({
    id: Number(p.id),
    userId: p.user_id ? Number(p.user_id) : null,
    label: p.role === 'guest' ? p.label : p.full_name,
    fullName: p.full_name || null,
    ageGroup: p.age_group,
    isStudent: Boolean(p.is_student),
    role: p.role,
  }));

  const eventsByDay = new Map();
  const visitsByDay = new Map();
  const transitionOverrides = new Map();

  for (const ev of eventsRes.rows) {
    if (!eventsByDay.has(ev.day_index)) eventsByDay.set(ev.day_index, []);
    eventsByDay.get(ev.day_index).push(ev);
    if (ev.event_type === 'transition' && ev.venue_id) {
      transitionOverrides.set(`${ev.day_index}:${ev.venue_id}`, {
        mode: ev.transport_mode,
        isModeOverridden: Boolean(ev.is_mode_overridden),
      });
    } else if (ev.event_type === 'visit' && ev.venue_id) {
      if (!visitsByDay.has(ev.day_index)) visitsByDay.set(ev.day_index, []);
      visitsByDay.get(ev.day_index).push({
        eventId: Number(ev.id),
        venue: formatVenueRow({ ...ev, id: ev.venue_id }),
        visitMinutes: Number(ev.visit_minutes || ev.default_visit_minutes),
        visitStatus: ev.visit_status,
      });
    }
  }

  for (const [dIdx, visits] of visitsByDay.entries()) {
    for (const v of visits) {
      const tr = transitionOverrides.get(`${dIdx}:${v.venue.id}`);
      if (tr) {
        v.transitionModeOverride = tr.mode;
        v.isModeOverridden = tr.isModeOverridden;
      }
    }
  }

  const dayPlannerInputs = daysRes.rows.map((d) => ({
    dayIndex: d.day_index,
    isoDate: toIsoDate(d.trip_date),
    startTime: d.custom_start_time || trip.daily_start_time,
    endTime: d.custom_end_time || trip.daily_end_time,
    lunchConfig: {
      enabled: d.lunch_enabled,
      durationMinutes: d.lunch_duration_minutes,
    },
    visits: visitsByDay.get(d.day_index) || [],
  }));

  const schedules = dayPlannerInputs.map((d) =>
    scheduleDay({
      ...d,
      defaultTransportMode: trip.transport_mode,
      getTransition,
    }),
  );

  // Veritabanındaki day is_valid/issues (örn. FR-09.4 mekan değişikliğinden gelen) ile birleştir
  const budget = computeTripBudget({
    days: dayPlannerInputs.map((d) => ({
      dayIndex: d.dayIndex,
      visits: d.visits.map((v) => ({
        eventId: v.eventId,
        venueId: v.venue.id,
        ticketPriceTl: v.venue.ticketPriceTl,
      })),
    })),
    people,
    budgetTl: trip.budget_tl,
    viewerUserId,
    isOwner,
  });

  const dayCostMap = new Map(budget.dayTotals.map((dt) => [dt.dayIndex, dt]));

  const days = daysRes.rows.map((d, idx) => {
    const sched = schedules[idx];
    const dayCost = dayCostMap.get(d.day_index);
    const visitCostMap = new Map((dayCost?.visitCosts || []).map((vc) => [vc.venueId, vc.totalTl]));

    const resolutions =
      !sched.isValid && isOwner
        ? computeResolutionsForDay({
            dayIndex: d.day_index,
            days: dayPlannerInputs,
            daySchedules: schedules,
            defaultTransportMode: trip.transport_mode,
            getTransition,
          })
        : [];

    const events = sched.events.map((ev) => {
      if (ev.eventType === 'visit') {
        return {
          ...ev,
          totalTicketCostTl: visitCostMap.get(ev.venueId) ?? 0,
        };
      }
      if (ev.eventType === 'transition') {
        return {
          ...ev,
          distanceKm: Math.round(((ev.distanceMeters || 0) / 1000) * 10) / 10,
          isApproximate: ev.source === 'average',
          explanation: ev.source === 'average' ? BR10_AVERAGE_EXPLANATION : null,
        };
      }
      return ev;
    });

    return {
      dayIndex: d.day_index,
      date: toIsoDate(d.trip_date),
      startTime: dayPlannerInputs[idx].startTime,
      endTime: dayPlannerInputs[idx].endTime,
      hasCustomWindow: Boolean(d.custom_start_time && d.custom_end_time),
      lunchEnabled: d.lunch_enabled,
      lunchDurationMinutes: d.lunch_duration_minutes,
      occupancyPercent: sched.occupancyPercent,
      visitCount: sched.visitCount,
      totalTransitionMinutes: sched.totalTransitionMinutes,
      averageTransitionCount: sched.averageTransitionCount,
      estimatedCostTl: dayCost?.totalCostTl ?? 0,
      isValid: sched.isValid && d.is_valid,
      issues: sched.issues,
      warnings: sched.warnings,
      resolutions,
      events,
    };
  });

  const tripList = listRes.rows.map((r) => ({
    id: Number(r.id),
    venueId: Number(r.venue_id),
    position: Number(r.position),
    isPlaced: Boolean(r.is_placed),
    unplacedReason: r.unplaced_reason,
    venue: formatVenueRow({ ...r, id: r.venue_id }),
  }));

  const totalVisits = days.reduce((s, d) => s + d.visitCount, 0);
  const unplacedItems = tripList.filter((i) => !i.isPlaced);

  const ownerRow = people.find((p) => p.role === 'owner');

  return {
    trip: {
      id: Number(trip.id),
      ownerId: Number(trip.owner_id),
      name: trip.name,
      city: trip.city,
      startDate: toIsoDate(trip.start_date),
      endDate: toIsoDate(trip.end_date),
      dailyStartTime: trip.daily_start_time,
      dailyEndTime: trip.daily_end_time,
      transportMode: trip.transport_mode,
      budgetTl: isOwner && trip.budget_tl !== null ? Number(trip.budget_tl) : null,
      status: trip.status,
      visibility: trip.visibility,
      approvedAt: trip.approved_at,
      ownerAgeGroup: ownerRow?.ageGroup || '18-64',
      ownerIsStudent: Boolean(ownerRow?.isStudent),
    },
    isOwner,
    // FR-30.4: Üyeye diğer kişilerin bilgileri gizlidir
    people: isOwner ? people : people.filter((p) => Number(p.userId) === Number(viewerUserId)),
    peopleCount: people.length,
    tripList,
    unplacedItems,
    days,
    summary: {
      totalVisits,
      unplacedCount: unplacedItems.length,
      allDaysValid: days.every((d) => d.isValid),
      budget,
    },
  };
}

/**
 * FR-17 a–h & FR-18: Planı elle düzenleme (sıralama, taşıma, süre, ekleme, çıkarma, geçiş türü, öğle molası, tek gün saat aralığı).
 */
export async function editTripPlan(tripId, userId, action = {}) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (![TRIP_STATUSES.DRAFT, TRIP_STATUSES.IN_PROGRESS].includes(trip.status)) {
    throw new AppError(
      400,
      trip.status === TRIP_STATUSES.PLANNED
        ? 'Planlandı durumundaki geziyi düzenlemek için önce "Düzenlemeye aç" işlemini kullanın.'
        : 'Tamamlandı veya İptal Edildi durumundaki gezi düzenlenemez.',
      { code: 'EDIT_NOT_ALLOWED_IN_STATUS' },
    );
  }

  const daysRes = await query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [
    id,
  ]);
  const todayIso = toIstanbulDateKey(now());

  const assertDayEditable = (dayIndex) => {
    const dayRow = daysRes.rows.find((d) => d.day_index === Number(dayIndex));
    if (!dayRow) {
      throw new AppError(400, 'Geçersiz gezi günü.', { code: 'INVALID_DAY' });
    }
    if (trip.status === TRIP_STATUSES.IN_PROGRESS) {
      const dayIso = toIsoDate(dayRow.trip_date);
      if (dayIso < todayIso) {
        throw new AppError(400, 'Devam Ediyor gezide geçmiş günler düzenlenemez.', {
          code: 'PAST_DAY_LOCKED',
        });
      }
    }
    return dayRow;
  };

  const getVisitsForDay = async (dayIndex) => {
    const res = await query(
      `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
              v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
              v.season_start, v.season_end, v.special_time_start, v.special_time_end,
              v.status, v.transport_data_status
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1 AND pe.day_index = $2
       ORDER BY pe.event_order ASC`,
      [id, dayIndex],
    );
    const visits = [];
    const transitions = new Map();
    for (const row of res.rows) {
      if (row.event_type === 'transition' && row.venue_id) {
        transitions.set(Number(row.venue_id), {
          mode: row.transport_mode,
          isModeOverridden: Boolean(row.is_mode_overridden),
        });
      } else if (row.event_type === 'visit' && row.venue_id) {
        visits.push({
          eventId: Number(row.id),
          venueId: Number(row.venue_id),
          venue: formatVenueRow({ ...row, id: row.venue_id }),
          visitMinutes: Number(row.visit_minutes || row.default_visit_minutes),
          visitStatus: row.visit_status,
        });
      }
    }
    for (const v of visits) {
      const tr = transitions.get(v.venueId);
      if (tr) {
        v.transitionModeOverride = tr.mode;
        v.isModeOverridden = tr.isModeOverridden;
      }
    }
    return visits;
  };

  const replaceDayVisits = async (client, dayIndex, visits) => {
    await client.query('DELETE FROM plan_events WHERE trip_id = $1 AND day_index = $2', [
      id,
      dayIndex,
    ]);
    let order = 1;
    for (let i = 0; i < visits.length; i += 1) {
      const v = visits[i];
      if (i > 0 && v.transitionModeOverride) {
        await client.query(
          `INSERT INTO plan_events (trip_id, day_index, event_order, event_type, start_time, end_time, venue_id, transport_mode, is_mode_overridden)
           VALUES ($1, $2, $3, 'transition', '00:00', '00:00', $4, $5, $6)`,
          [id, dayIndex, order++, v.venueId, v.transitionModeOverride, Boolean(v.isModeOverridden)],
        );
      }
      await client.query(
        `INSERT INTO plan_events (trip_id, day_index, event_order, event_type, start_time, end_time, venue_id, visit_minutes, visit_status)
         VALUES ($1, $2, $3, 'visit', '00:00', '00:00', $4, $5, $6)`,
        [id, dayIndex, order++, v.venueId, v.visitMinutes, v.visitStatus || 'pending'],
      );
    }
  };

  const assertBlockingRulesForPlacement = (venue, dayRow, existingDayVisits, allowDuplicateCheck = true) => {
    if (venue.status !== 'active') {
      throw new AppError(400, `${venue.name} pasif durumda olduğu için eklenemez.`, {
        code: 'VENUE_PASSIVE',
      });
    }
    if (venue.transportDataStatus !== 'ready') {
      throw new AppError(400, `${venue.name} için ulaşım verisi bekleniyor.`, {
        code: 'VENUE_TRANSPORT_PENDING',
      });
    }
    if (
      existingDayVisits.length >= BUSINESS_RULES.BR04_MAX_VISITS_PER_DAY
    ) {
      throw new AppError(400, 'Bir günde en fazla 8 ziyaret olabilir (BR-04).', {
        code: 'MAX_VISITS_PER_DAY',
      });
    }
    if (allowDuplicateCheck && existingDayVisits.some((v) => v.venueId === venue.id)) {
      throw new AppError(400, 'Aynı mekan bir günde en fazla bir kez ziyaret edilebilir.', {
        code: 'DUPLICATE_VENUE_IN_DAY',
      });
    }
    const isoDate = toIsoDate(dayRow.trip_date);
    if (!isDateInSeason(isoDate, venue.seasonStart, venue.seasonEnd)) {
      throw new AppError(
        400,
        `${venue.name} bu tarihte mevsim (${venue.seasonStart}–${venue.seasonEnd}) dışındadır.`,
        { code: 'OUT_OF_SEASON' },
      );
    }
    const dayKey = getDayKeyFromIsoDate(isoDate);
    if (!venue.openingHours?.[dayKey] || venue.openingHours[dayKey].closed) {
      throw new AppError(400, `${venue.name} seçilen günde kapalıdır.`, {
        code: 'VENUE_CLOSED_ON_DAY',
      });
    }
  };

  const op = action.type;

  if (op === 'reorder') {
    // FR-17 a) Aynı gün içinde sıra değiştirme
    const { dayIndex, fromIndex, toIndex } = action;
    assertDayEditable(dayIndex);
    const visits = await getVisitsForDay(dayIndex);
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= visits.length ||
      toIndex >= visits.length
    ) {
      throw new AppError(400, 'Geçersiz sıralama konumu.', { code: 'INVALID_REORDER' });
    }
    if (trip.status === TRIP_STATUSES.IN_PROGRESS) {
      if (visits[fromIndex].visitStatus !== 'pending' || visits[toIndex].visitStatus !== 'pending') {
        throw new AppError(400, 'Başlamış veya tamamlanmış ziyaretin sırası değiştirilemez.', {
          code: 'STARTED_VISIT_LOCKED',
        });
      }
    }
    const [moved] = visits.splice(fromIndex, 1);
    visits.splice(toIndex, 0, moved);

    await withTransaction(async (client) => {
      await replaceDayVisits(client, dayIndex, visits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'move_day') {
    // FR-17 b) Ziyareti başka bir günün sonuna taşıma
    const { fromDayIndex, visitIndex, toDayIndex } = action;
    assertDayEditable(fromDayIndex);
    const targetDayRow = assertDayEditable(toDayIndex);
    if (Number(fromDayIndex) === Number(toDayIndex)) {
      throw new AppError(400, 'Hedef gün mevcut günden farklı olmalıdır.', { code: 'SAME_DAY' });
    }

    const fromVisits = await getVisitsForDay(fromDayIndex);
    const toVisits = await getVisitsForDay(toDayIndex);

    if (!Number.isInteger(visitIndex) || visitIndex < 0 || visitIndex >= fromVisits.length) {
      throw new AppError(400, 'Taşınacak ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    }
    const moved = fromVisits[visitIndex];
    if (trip.status === TRIP_STATUSES.IN_PROGRESS && moved.visitStatus !== 'pending') {
      throw new AppError(400, 'Başlamış veya tamamlanmış ziyaret taşınamaz.', {
        code: 'STARTED_VISIT_LOCKED',
      });
    }

    assertBlockingRulesForPlacement(moved.venue, targetDayRow, toVisits, true);

    fromVisits.splice(visitIndex, 1);
    toVisits.push({ ...moved, transitionModeOverride: null, isModeOverridden: false });

    await withTransaction(async (client) => {
      await replaceDayVisits(client, fromDayIndex, fromVisits);
      await replaceDayVisits(client, toDayIndex, toVisits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'set_duration') {
    // FR-17 c) Ziyaret süresini değiştirme (BR-05)
    const { dayIndex, visitIndex, durationMinutes } = action;
    assertDayEditable(dayIndex);
    const dur = Number(durationMinutes);
    if (
      !Number.isInteger(dur) ||
      dur < BUSINESS_RULES.BR05_MIN_VISIT_MINUTES ||
      dur > BUSINESS_RULES.BR05_MAX_VISIT_MINUTES ||
      dur % BUSINESS_RULES.BR05_VISIT_STEP_MINUTES !== 0
    ) {
      throw new AppError(400, "Ziyaret süresi 15–480 dakika arasında ve 15'in katı olmalıdır (BR-05).", {
        code: 'INVALID_VISIT_DURATION',
      });
    }
    const visits = await getVisitsForDay(dayIndex);
    if (!Number.isInteger(visitIndex) || visitIndex < 0 || visitIndex >= visits.length) {
      throw new AppError(400, 'Ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    }
    if (trip.status === TRIP_STATUSES.IN_PROGRESS && visits[visitIndex].visitStatus !== 'pending') {
      throw new AppError(400, 'Başlamış veya tamamlanmış ziyaretin süresi değiştirilemez.', {
        code: 'STARTED_VISIT_LOCKED',
      });
    }
    visits[visitIndex].visitMinutes = dur;

    await withTransaction(async (client) => {
      await replaceDayVisits(client, dayIndex, visits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'add_venue_to_day') {
    // FR-17 d) Yerleştirilmemiş veya katalogdan yeni bir mekanı günün sonuna ekleme
    const { dayIndex, venueId } = action;
    const dayRow = assertDayEditable(dayIndex);
    const vRes = await query('SELECT * FROM venues WHERE id = $1', [Number(venueId)]);
    if (vRes.rowCount === 0) {
      throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
    }
    const venue = formatVenueRow(vRes.rows[0]);
    if (venue.city !== trip.city) {
      throw new AppError(400, 'Yalnızca gezinin şehrindeki mekanlar eklenebilir.', {
        code: 'CITY_MISMATCH',
      });
    }

    const dayVisits = await getVisitsForDay(dayIndex);
    assertBlockingRulesForPlacement(venue, dayRow, dayVisits, true);

    const listRes = await query('SELECT * FROM trip_list_items WHERE trip_id = $1 ORDER BY position ASC', [id]);
    const inList = listRes.rows.some((r) => Number(r.venue_id) === venue.id);
    if (!inList && listRes.rowCount >= daysRes.rowCount * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER) {
      throw new AppError(
        400,
        `Bu gezi için en fazla ${daysRes.rowCount * BUSINESS_RULES.BR04_MAX_TRIP_LIST_MULTIPLIER} mekan seçebilirsiniz.`,
        { code: 'TRIP_LIST_FULL' },
      );
    }

    dayVisits.push({
      venueId: venue.id,
      venue,
      visitMinutes: venue.defaultVisitMinutes,
      visitStatus: 'pending',
    });

    await withTransaction(async (client) => {
      if (!inList) {
        const nextPos =
          listRes.rows.length > 0 ? Math.max(...listRes.rows.map((r) => r.position)) + 1 : 1;
        await client.query(
          `INSERT INTO trip_list_items (trip_id, venue_id, position, is_placed)
           VALUES ($1, $2, $3, TRUE)`,
          [id, venue.id, nextPos],
        );
      }
      await replaceDayVisits(client, dayIndex, dayVisits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'remove_visit') {
    // FR-17 e) Ziyareti plandan çıkarma (mekan gezi listesinde "Yerleştirilmemiş" kalır)
    const { dayIndex, visitIndex } = action;
    assertDayEditable(dayIndex);
    const visits = await getVisitsForDay(dayIndex);
    if (!Number.isInteger(visitIndex) || visitIndex < 0 || visitIndex >= visits.length) {
      throw new AppError(400, 'Ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    }
    if (trip.status === TRIP_STATUSES.IN_PROGRESS && visits[visitIndex].visitStatus !== 'pending') {
      throw new AppError(400, 'Başlamış veya tamamlanmış ziyaret plandan çıkarılamaz.', {
        code: 'STARTED_VISIT_LOCKED',
      });
    }
    visits.splice(visitIndex, 1);

    await withTransaction(async (client) => {
      await replaceDayVisits(client, dayIndex, visits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'set_transition_mode') {
    // FR-17 f) Tek bir geçişin ulaşım türünü değiştirme (gezinin genel türü değişmez)
    const { dayIndex, toVenueId, transportMode } = action;
    assertDayEditable(dayIndex);
    const validModes = Object.values(TRANSPORT_MODES);
    if (!validModes.includes(transportMode)) {
      throw new AppError(400, 'Geçersiz ulaşım türü.', { code: 'INVALID_MODE' });
    }
    if (transportMode === TRANSPORT_MODES.TRANSIT && !env.features.transit) {
      throw new AppError(400, 'Toplu taşıma özelliği kapalıdır.', { code: 'TRANSIT_DISABLED' });
    }

    const visits = await getVisitsForDay(dayIndex);
    const targetIdx = visits.findIndex((v) => v.venueId === Number(toVenueId));
    if (targetIdx <= 0) {
      throw new AppError(400, 'Güncellenecek geçiş bulunamadı.', { code: 'TRANSITION_NOT_FOUND' });
    }
    if (trip.status === TRIP_STATUSES.IN_PROGRESS && visits[targetIdx].visitStatus !== 'pending') {
      throw new AppError(400, 'Başlamış ziyaretin geçişi değiştirilemez.', {
        code: 'STARTED_VISIT_LOCKED',
      });
    }

    visits[targetIdx].transitionModeOverride = transportMode;
    visits[targetIdx].isModeOverridden = true;

    await withTransaction(async (client) => {
      await replaceDayVisits(client, dayIndex, visits);
      await persistScheduledDays(id, client);
    });
  } else if (op === 'set_lunch') {
    // FR-17 g) Öğle molasını kaldırma, geri ekleme veya süresini 30–90 dk (15'in katı) değiştirme
    const { dayIndex, enabled, durationMinutes } = action;
    assertDayEditable(dayIndex);
    if (enabled !== undefined && enabled !== null && typeof enabled !== 'boolean') {
      throw new AppError(400, 'Geçersiz öğle molası durumu.', { code: 'INVALID_LUNCH_ENABLED' });
    }
    let dur = null;
    if (durationMinutes !== undefined && durationMinutes !== null) {
      dur = Number(durationMinutes);
      if (
        !Number.isInteger(dur) ||
        dur < BUSINESS_RULES.BR11_MIN_DURATION_MINUTES ||
        dur > BUSINESS_RULES.BR11_MAX_DURATION_MINUTES ||
        dur % BUSINESS_RULES.BR11_STEP_MINUTES !== 0
      ) {
        throw new AppError(400, "Öğle molası süresi 30–90 dakika arasında ve 15'in katı olmalıdır.", {
          code: 'INVALID_LUNCH_DURATION',
        });
      }
    }

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE trip_days
         SET lunch_enabled = $1,
             lunch_duration_minutes = COALESCE($2, lunch_duration_minutes)
         WHERE trip_id = $3 AND day_index = $4`,
        [enabled ?? null, dur, id, dayIndex],
      );
      await persistScheduledDays(id, client);
    });
  } else if (op === 'set_day_window') {
    // FR-17 h) / RR-05: Tek bir günün zaman aralığını BR-02 içinde değiştirme (diğer günler etkilenmez)
    const { dayIndex, startTime, endTime } = action;
    assertDayEditable(dayIndex);
    const errMsg = validateDayTimeWindow(startTime, endTime);
    if (errMsg) {
      throw new AppError(400, errMsg, { code: 'INVALID_DAY_WINDOW' });
    }

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE trip_days
         SET custom_start_time = $1, custom_end_time = $2
         WHERE trip_id = $3 AND day_index = $4`,
        [startTime, endTime, id, dayIndex],
      );
      await persistScheduledDays(id, client);
    });
  } else {
    throw new AppError(400, 'Desteklenmeyen plan düzenleme işlemi.', {
      code: 'UNKNOWN_EDIT_ACTION',
    });
  }

  await notifyTripMembers(id, userId, {
    type: NOTIFICATION_TYPES.PLAN_UPDATED,
    message: `"${trip.name}" gezi planı güncellendi.`,
  });

  return getTripPlan(id, userId, true);
}

/**
 * FR-19 & FR-23 / RR-16 (T2 -> T4): Planı onaylama.
 */
export async function approveTrip(tripId, userId, { confirmUnplaced = false } = {}) {
  const id = Number(tripId);
  const plan = await getTripPlan(id, userId, true);

  if (plan.trip.status !== TRIP_STATUSES.DRAFT) {
    throw new AppError(400, 'Yalnızca Taslak durumundaki plan onaylanabilir.', {
      code: 'TRIP_NOT_DRAFT',
    });
  }

  const missingConditions = [];
  if (plan.summary.totalVisits < 1) {
    missingConditions.push('En az bir ziyaret plana yerleştirilmiş olmalıdır.');
  }
  if (!plan.summary.allDaysValid) {
    missingConditions.push('Tüm günler "Uygun" durumda olmalıdır.');
  }
  const todayIso = toIstanbulDateKey(now());
  if (plan.trip.startDate < todayIso) {
    missingConditions.push('Gezinin başlangıç tarihi bugünden önce olamaz.');
  }

  if (missingConditions.length > 0) {
    throw new AppError(400, missingConditions.join(' '), {
      code: 'APPROVAL_CONDITIONS_NOT_MET',
      fieldErrors: { conditions: missingConditions },
    });
  }

  // FR-19.3: Yerleştirilmemiş mekan varsa onay sorusu
  if (plan.summary.unplacedCount > 0 && !confirmUnplaced) {
    return {
      requiresConfirmation: true,
      unplacedCount: plan.summary.unplacedCount,
      message: `${plan.summary.unplacedCount} mekan plana dahil edilmedi. Yine de onaylıyor musunuz?`,
    };
  }

  const current = now();
  // RR-16 / T4: Başlangıç günü onayı verildiğinde Planlandı -> Devam Ediyor
  const nextStatus =
    plan.trip.startDate <= todayIso ? TRIP_STATUSES.IN_PROGRESS : TRIP_STATUSES.PLANNED;

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE trips
       SET status = $1, approved_at = $2
       WHERE id = $3`,
      [nextStatus, current, id],
    );

    if (nextStatus === TRIP_STATUSES.IN_PROGRESS) {
      await expirePendingJoinRequests(
        (sql, params) => client.query(sql, params),
        id,
        plan.trip.name,
      );
    }
  });

  return getTripPlan(id, userId, true);
}

/**
 * FR-20 (T3): Planlandı -> Taslak (Düzenlemeye aç).
 */
export async function reopenTripForEditing(tripId, userId) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.PLANNED) {
    throw new AppError(400, 'Yalnızca Planlandı durumundaki gezi düzenlemeye açılabilir.', {
      code: 'INVALID_STATUS_TRANSITION',
    });
  }

  await query(`UPDATE trips SET status = 'draft' WHERE id = $1`, [id]);

  await notifyTripMembers(id, userId, {
    type: NOTIFICATION_TYPES.TRIP_STATUS_CHANGED,
    message: `"${trip.name}" gezisi düzenlemeye açıldı.`,
  });

  return getTripPlan(id, userId, true);
}

/**
 * FR-21 (T7/T8): Taslak ya da Planlandı -> İptal Edildi.
 */
export async function cancelTrip(tripId, userId) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status === TRIP_STATUSES.IN_PROGRESS) {
    throw new AppError(400, 'Devam Ediyor durumundaki gezi iptal edilemez; "Geziyi bitir" kullanın.', {
      code: 'CANNOT_CANCEL_IN_PROGRESS',
    });
  }
  if (![TRIP_STATUSES.DRAFT, TRIP_STATUSES.PLANNED].includes(trip.status)) {
    throw new AppError(400, 'Bu gezi iptal edilemez.', { code: 'INVALID_STATUS_TRANSITION' });
  }

  const current = now();
  await withTransaction(async (client) => {
    await client.query(`UPDATE trips SET status = 'cancelled' WHERE id = $1`, [id]);
    await expirePendingJoinRequests((sql, params) => client.query(sql, params), id, trip.name);
    await client.query(
      `UPDATE trip_locations SET is_sharing = FALSE, hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
      [id, current],
    );
    await client.query(
      `UPDATE trip_meeting_points SET hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
      [id, current],
    );
  });

  await notifyTripMembers(id, userId, {
    type: NOTIFICATION_TYPES.TRIP_STATUS_CHANGED,
    message: `"${trip.name}" gezisi iptal edildi.`,
  });

  return getTripPlan(id, userId, true);
}

/**
 * FR-23.3 (T6) & FR-46: Devam Ediyor -> Tamamlandı ("Geziyi bitir").
 */
export async function finishTrip(tripId, userId) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.IN_PROGRESS) {
    throw new AppError(400, 'Yalnızca Devam Ediyor durumundaki gezi bitirilebilir.', {
      code: 'INVALID_STATUS_TRANSITION',
    });
  }

  const current = now();
  await withTransaction(async (client) => {
    await client.query(`UPDATE trips SET status = 'completed' WHERE id = $1`, [id]);
    // FR-46.1 / V4-V5: Bekliyor -> Atlandı, Buradayım -> Ziyaret Edildi
    await client.query(
      `UPDATE plan_events
       SET visit_status = CASE
         WHEN visit_status = 'pending' THEN 'skipped'
         WHEN visit_status = 'checked_in' THEN 'visited'
         ELSE visit_status
       END
       WHERE trip_id = $1 AND event_type = 'visit'`,
      [id],
    );
    await client.query(
      `UPDATE trip_locations SET is_sharing = FALSE, hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
      [id, current],
    );
    await client.query(
      `UPDATE trip_meeting_points SET hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
      [id, current],
    );
  });

  return getTripPlan(id, userId, true);
}

/**
 * FR-23.1–23.2 (T4, T5, T9 & Taslak başlangıç uyarısı): Zamanlayıcı tarafından çalıştırılan otomatik durum geçişleri.
 */
export async function processAutomaticTripTransitions() {
  const todayIso = toIstanbulDateKey(now());

  // 1. T4: Başlangıç günü 00:00'da Planlandı -> Devam Ediyor
  const toStartRes = await query(
    `SELECT id, name FROM trips
     WHERE status = 'planned' AND start_date <= $1::date`,
    [todayIso],
  );
  for (const row of toStartRes.rows) {
    await withTransaction(async (client) => {
      await client.query(`UPDATE trips SET status = 'in_progress' WHERE id = $1`, [row.id]);
      await expirePendingJoinRequests((sql, params) => client.query(sql, params), row.id, row.name);
    });
  }

  // 2. T5: Bitiş gününün ertesi günü 00:00'da Devam Ediyor -> Tamamlandı
  const toCompleteRes = await query(
    `SELECT id FROM trips
     WHERE status = 'in_progress' AND end_date < $1::date`,
    [todayIso],
  );
  const current = now();
  for (const row of toCompleteRes.rows) {
    await withTransaction(async (client) => {
      await client.query(`UPDATE trips SET status = 'completed' WHERE id = $1`, [row.id]);
      await client.query(
        `UPDATE plan_events
         SET visit_status = CASE
           WHEN visit_status = 'pending' THEN 'skipped'
           WHEN visit_status = 'checked_in' THEN 'visited'
           ELSE visit_status
         END
         WHERE trip_id = $1 AND event_type = 'visit'`,
        [row.id],
      );
      await client.query(
        `UPDATE trip_locations SET is_sharing = FALSE, hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
        [row.id, current],
      );
      await client.query(
        `UPDATE trip_meeting_points SET hidden_at = $2 WHERE trip_id = $1 AND hidden_at IS NULL`,
        [row.id, current],
      );
    });
  }

  // 3. T9: Bitiş gününün ertesi günü 00:00'da hâlâ Taslak olan gezi İptal Edildi olur
  const draftExpiredRes = await query(
    `SELECT id, owner_id, name FROM trips
     WHERE status = 'draft' AND end_date < $1::date`,
    [todayIso],
  );
  for (const row of draftExpiredRes.rows) {
    await query(`UPDATE trips SET status = 'cancelled' WHERE id = $1`, [row.id]);
    await createNotification({
      userId: Number(row.owner_id),
      type: NOTIFICATION_TYPES.DRAFT_TRIP_DATE_ALERT,
      message: `"${row.name}" taslak gezisinin tarihleri geçtiği için otomatik iptal edildi.`,
      link: '/gezilerim',
      tripId: Number(row.id),
    });
  }

  // 4. FR-23.1: Başlangıç günü 00:00'da durumu Taslak olan gezi değişmez; sahibine bildirim gider
  const draftStartedRes = await query(
    `SELECT id, owner_id, name FROM trips
     WHERE status = 'draft'
       AND start_date <= $1::date
       AND end_date >= $1::date
       AND draft_date_alert_sent = FALSE`,
    [todayIso],
  );
  for (const row of draftStartedRes.rows) {
    await query(`UPDATE trips SET draft_date_alert_sent = TRUE WHERE id = $1`, [row.id]);
    await createNotification({
      userId: Number(row.owner_id),
      type: NOTIFICATION_TYPES.DRAFT_TRIP_DATE_ALERT,
      message: 'Gezinizin tarihi geldi ama plan onaylanmadı.',
      link: `/gezilerim/${row.id}/plan`,
      tripId: Number(row.id),
    });
  }

  return {
    started: toStartRes.rowCount,
    completed: toCompleteRes.rowCount,
    draftCancelled: draftExpiredRes.rowCount,
    draftAlerted: draftStartedRes.rowCount,
  };
}
