import {
  BUSINESS_RULES,
  SYSTEM_LIMITS,
  TRIP_STATUSES,
} from '@gezirota/shared/businessRules';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { scheduleDay } from '@gezirota/shared/routePlanner';
import { computeRemainingReplan, haversineDistanceMeters } from '@gezirota/shared/trackingAndSocial';
import {
  getDayKeyFromIsoDate,
  minutesToTime,
  timeToMinutes,
} from '@gezirota/shared/venueValidation';
import { query, withTransaction } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { createNotification } from './notificationService.js';
import {
  buildTransitionResolver,
  formatVenueRow,
  notifyTripMembers,
  persistScheduledDays,
  toIsoDate,
} from './tripService.js';

function getCurrentIstanbulMinutes(currentDate) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: SYSTEM_LIMITS.TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const [hStr, mStr] = formatter.format(currentDate).split(':');
  const h = hStr === '24' ? 0 : Number(hStr);
  return h * 60 + Number(mStr);
}

async function loadInProgressTodayContext(tripId) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) {
    throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  }
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.IN_PROGRESS) {
    throw new AppError(400, 'Bu işlem yalnızca Devam Ediyor durumundaki gezide yapılabilir.', {
      code: 'TRIP_NOT_IN_PROGRESS',
    });
  }

  const current = now();
  const todayIso = toIstanbulDateKey(current);
  const daysRes = await query('SELECT * FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [
    id,
  ]);

  const todayRow =
    daysRes.rows.find((d) => toIsoDate(d.trip_date) === todayIso) ||
    daysRes.rows[0];

  if (!todayRow) {
    throw new AppError(400, 'Gezi günü bulunamadı.', { code: 'DAY_NOT_FOUND' });
  }

  const eventsRes = await query(
    `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
            v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
            v.season_start, v.season_end, v.special_time_start, v.special_time_end,
            v.status, v.transport_data_status
     FROM plan_events pe
     LEFT JOIN venues v ON v.id = pe.venue_id
     WHERE pe.trip_id = $1 AND pe.day_index = $2
     ORDER BY pe.event_order ASC`,
    [id, todayRow.day_index],
  );

  return { trip, current, todayIso, days: daysRes.rows, todayRow, events: eventsRes.rows };
}

/**
 * FR-31 – FR-35: Bugün ekranı görünümü.
 */
export async function getTodayView(tripId, viewerUserId, isOwner, extra = {}) {
  const { trip, current, todayIso, days, todayRow, events } =
    await loadInProgressTodayContext(tripId);
  const nowMin = getCurrentIstanbulMinutes(current);

  const dayStartTime = todayRow.custom_start_time || trip.daily_start_time;
  const dayEndTime = todayRow.custom_end_time || trip.daily_end_time;
  const dayEndMin = timeToMinutes(dayEndTime);

  const visits = events.filter((e) => e.event_type === 'visit');
  const checkedInEvent = visits.find((e) => e.visit_status === 'checked_in') || null;
  const nextPendingEvent = visits.find((e) => e.visit_status === 'pending') || null;

  let nextVisitMinutesRemaining = null;
  if (nextPendingEvent) {
    nextVisitMinutesRemaining = Math.max(0, timeToMinutes(nextPendingEvent.start_time) - nowMin);
  }

  // FR-32: Buradayım durumundaki ziyaretin planlanan bitiş saati geldiğinde uzatma sorusu
  let extensionPrompt = null;
  if (checkedInEvent) {
    const plannedEndMin = timeToMinutes(checkedInEvent.end_time);
    if (nowMin >= plannedEndMin) {
      const currentDuration = Number(checkedInEvent.visit_minutes);
      const dayKey = getDayKeyFromIsoDate(toIsoDate(todayRow.trip_date));
      const dayHours = checkedInEvent.opening_hours?.[dayKey];
      const closeTime = dayHours && !dayHours.closed ? dayHours.close : null;
      const closeMin = closeTime ? timeToMinutes(closeTime) : null;

      const options = [15, 30, 60]
        .filter((add) => currentDuration + add <= BUSINESS_RULES.BR05_MAX_VISIT_MINUTES)
        .map((add) => {
          const newEndMin = plannedEndMin + add;
          const exceedsClose = closeMin !== null && newEndMin > closeMin;
          return {
            extraMinutes: add,
            label: add === 60 ? '+1 sa' : `+${add} dk`,
            warning: exceedsClose ? `Mekan ${closeTime}'de kapanıyor.` : null,
          };
        });

      extensionPrompt = {
        eventId: Number(checkedInEvent.id),
        venueName: checkedInEvent.name,
        message: `${checkedInEvent.name} için planlanan süre doldu. Biraz daha kalacak mısınız?`,
        options,
      };
    }
  }

  // FR-31.5 / RR-18: Aynı gün ve en geç 5 dk içinde geri alma kontrolü
  let canUndo = false;
  let lastMarkedEventId = null;
  const markedEvents = visits
    .filter((e) => e.last_marked_at && toIsoDate(e.last_marked_at) === todayIso)
    .sort((a, b) => new Date(b.last_marked_at).getTime() - new Date(a.last_marked_at).getTime());

  if (markedEvents.length > 0) {
    const latest = markedEvents[0];
    const diffMs = current.getTime() - new Date(latest.last_marked_at).getTime();
    if (diffMs >= 0 && diffMs <= BUSINESS_RULES.BR19_UNDO_CHECKIN_MAX_MINUTES * 60 * 1000) {
      canUndo = true;
      lastMarkedEventId = Number(latest.id);
    }
  }

  // Kalan pending ziyaretlerde çakışma/kapanış/gün sonu kontrolü (FR-33.3 seçenekleri)
  const tomorrowRow = days.find((d) => d.day_index === todayRow.day_index + 1) || null;
  let tomorrowVisits = [];
  if (tomorrowRow) {
    const tEventsRes = await query(
      `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
              v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
              v.season_start, v.season_end, v.special_time_start, v.special_time_end,
              v.status, v.transport_data_status
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1 AND pe.day_index = $2 AND pe.event_type = 'visit'
       ORDER BY pe.event_order ASC`,
      [Number(tripId), tomorrowRow.day_index],
    );
    tomorrowVisits = tEventsRes.rows.map((r) => ({
      venue: formatVenueRow({ ...r, id: r.venue_id }),
      visitMinutes: Number(r.visit_minutes),
    }));
  }

  const getTransition = await buildTransitionResolver(trip.city);
  const conflictResolutions = [];

  for (const v of visits) {
    if (v.visit_status !== 'pending') continue;
    const vStartMin = timeToMinutes(v.start_time);
    const vEndMin = timeToMinutes(v.end_time);
    const venueObj = formatVenueRow({ ...v, id: v.venue_id });
    const dayKey = getDayKeyFromIsoDate(toIsoDate(todayRow.trip_date));
    const closeStr = venueObj.openingHours?.[dayKey]?.close || null;
    const closeMin = closeStr ? timeToMinutes(closeStr) : null;
    const exceedsClose = closeMin !== null && vEndMin > closeMin;
    const exceedsDay = vEndMin > dayEndMin;

    if (exceedsClose || exceedsDay) {
      let canMoveTomorrow = false;
      // RR-21: Ertesi günde en fazla 7 ziyaret varsa ve o gün kurallara uygun yerleşiyorsa
      if (
        tomorrowRow &&
        tomorrowVisits.length <= BUSINESS_RULES.BR04_MOVE_TO_TOMORROW_MAX_EXISTING_VISITS &&
        !tomorrowVisits.some((tv) => tv.venue.id === venueObj.id)
      ) {
        const sim = scheduleDay({
          dayIndex: tomorrowRow.day_index,
          isoDate: toIsoDate(tomorrowRow.trip_date),
          startTime: tomorrowRow.custom_start_time || trip.daily_start_time,
          endTime: tomorrowRow.custom_end_time || trip.daily_end_time,
          visits: [...tomorrowVisits, { venue: venueObj, visitMinutes: Number(v.visit_minutes) }],
          defaultTransportMode: trip.transport_mode,
          lunchConfig: {
            enabled: tomorrowRow.lunch_enabled,
            durationMinutes: tomorrowRow.lunch_duration_minutes,
          },
          getTransition,
        });
        canMoveTomorrow = sim.isValid;
      }

      const limitEnd = closeMin !== null ? Math.min(closeMin, dayEndMin) : dayEndMin;
      const avail = limitEnd - vStartMin;
      let shortenToMinutes = null;
      if (avail >= BUSINESS_RULES.BR05_MIN_VISIT_MINUTES) {
        const cand =
          Math.floor(avail / BUSINESS_RULES.BR05_VISIT_STEP_MINUTES) *
          BUSINESS_RULES.BR05_VISIT_STEP_MINUTES;
        if (cand >= BUSINESS_RULES.BR05_MIN_VISIT_MINUTES && cand < Number(v.visit_minutes)) {
          shortenToMinutes = cand;
        }
      }

      conflictResolutions.push({
        eventId: Number(v.id),
        venueId: Number(v.venue_id),
        venueName: v.name,
        arrivalTime: v.start_time,
        closeTime: closeStr,
        visitMinutes: Number(v.visit_minutes),
        canMoveTomorrow,
        shortenToMinutes,
        canRemove: true,
        canContinueAnyway: true,
        mayMiss: Boolean(v.may_miss),
      });
    }
  }

  return {
    tripId: Number(trip.id),
    tripName: trip.name,
    isOwner,
    todayDate: toIsoDate(todayRow.trip_date),
    dayIndex: todayRow.day_index,
    dayStartTime,
    dayEndTime,
    nowTime: minutesToTime(nowMin),
    checkedInEvent: checkedInEvent
      ? {
          id: Number(checkedInEvent.id),
          venueId: Number(checkedInEvent.venue_id),
          venueName: checkedInEvent.name,
          startTime: checkedInEvent.start_time,
          endTime: checkedInEvent.end_time,
          visitMinutes: Number(checkedInEvent.visit_minutes),
        }
      : null,
    nextPendingEvent: nextPendingEvent
      ? {
          id: Number(nextPendingEvent.id),
          venueId: Number(nextPendingEvent.venue_id),
          venueName: nextPendingEvent.name,
          startTime: nextPendingEvent.start_time,
          endTime: nextPendingEvent.end_time,
          minutesRemaining: nextVisitMinutesRemaining,
        }
      : null,
    extensionPrompt,
    canUndo,
    lastMarkedEventId,
    conflictResolutions,
    events: events.map((ev) => ({
      id: Number(ev.id),
      eventOrder: ev.event_order,
      eventType: ev.event_type,
      startTime: ev.start_time,
      endTime: ev.end_time,
      venueId: ev.venue_id ? Number(ev.venue_id) : null,
      venueName: ev.name || null,
      visitMinutes: ev.visit_minutes ? Number(ev.visit_minutes) : null,
      visitStatus: ev.visit_status,
      mayMiss: Boolean(ev.may_miss),
      transportMode: ev.transport_mode,
      durationMinutes: ev.duration_minutes ? Number(ev.duration_minutes) : null,
      actualArrivalAt: ev.actual_arrival_at,
      actualDepartureAt: ev.actual_departure_at,
    })),
    ...extra,
  };
}

/**
 * Bugünün olay listesini sabitlenmiş (tamamlanmış/atlanan/buradayım) önek +
 * kalan pending ziyaretlerin yeniden zamanlanmış haliyle birleştirip DB'ye yazar.
 */
async function applyReplanFromCursor(client, { trip, todayRow, events, fixedPrefixEvents, remainingPendingRows, startFromMin, prevVenue, lunchAlreadyTaken }) {
  const getTransition = await buildTransitionResolver(trip.city);
  const dayStartTime = todayRow.custom_start_time || trip.daily_start_time;
  const dayEndTime = todayRow.custom_end_time || trip.daily_end_time;

  const replan = computeRemainingReplan({
    remainingVisits: remainingPendingRows.map((r) => {
      const trRow = events.find(
        (e) => e.event_type === 'transition' && Number(e.venue_id) === Number(r.venue_id),
      );
      return {
        eventId: Number(r.id),
        venue: formatVenueRow({ ...r, id: r.venue_id }),
        visitMinutes: Number(r.visit_minutes),
        visitStatus: r.visit_status,
        mayMiss: Boolean(r.may_miss),
        transitionModeOverride: trRow?.transport_mode || null,
        isModeOverridden: Boolean(trRow?.is_mode_overridden),
      };
    }),
    startFromMin,
    dayStartMin: timeToMinutes(dayStartTime),
    dayEndMin: timeToMinutes(dayEndTime),
    isoDate: toIsoDate(todayRow.trip_date),
    defaultTransportMode: trip.transport_mode,
    lunchConfig: {
      enabled: todayRow.lunch_enabled,
      durationMinutes: todayRow.lunch_duration_minutes,
    },
    lunchAlreadyTaken,
    prevVenue,
    getTransition,
  });

  // Sabit önekteki ziyaretlerin id'lerini koruyarak bugünün tüm satırlarını temizle ve yeniden yaz
  await client.query(
    'DELETE FROM plan_events WHERE trip_id = $1 AND day_index = $2',
    [trip.id, todayRow.day_index],
  );

  let order = 1;
  for (const fx of fixedPrefixEvents) {
    await client.query(
      `INSERT INTO plan_events (
         trip_id, day_index, event_order, event_type, start_time, end_time,
         venue_id, visit_minutes, visit_status, transport_mode, duration_minutes,
         distance_meters, source, is_mode_overridden, actual_arrival_at,
         actual_departure_at, may_miss, last_marked_at, previous_visit_status, idempotency_key
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [
        trip.id,
        todayRow.day_index,
        order++,
        fx.event_type,
        fx.start_time,
        fx.end_time,
        fx.venue_id ?? null,
        fx.visit_minutes ?? null,
        fx.visit_status || 'pending',
        fx.transport_mode ?? null,
        fx.duration_minutes ?? null,
        fx.distance_meters ?? null,
        fx.source ?? null,
        Boolean(fx.is_mode_overridden),
        fx.actual_arrival_at ?? null,
        fx.actual_departure_at ?? null,
        Boolean(fx.may_miss),
        fx.last_marked_at ?? null,
        fx.previous_visit_status ?? null,
        fx.idempotency_key ?? null,
      ],
    );
  }

  for (const ev of replan.events) {
    if (ev.eventType === 'visit') {
      const orig = remainingPendingRows.find((r) => Number(r.id) === Number(ev.eventId));
      await client.query(
        `INSERT INTO plan_events (
           trip_id, day_index, event_order, event_type, start_time, end_time,
           venue_id, visit_minutes, visit_status, may_miss,
           last_marked_at, previous_visit_status, idempotency_key
         )
         VALUES ($1,$2,$3,'visit',$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          trip.id,
          todayRow.day_index,
          order++,
          ev.startTime,
          ev.endTime,
          ev.venueId,
          ev.visitMinutes,
          ev.visitStatus || 'pending',
          Boolean(orig?.may_miss),
          orig?.last_marked_at ?? null,
          orig?.previous_visit_status ?? null,
          orig?.idempotency_key ?? null,
        ],
      );
    } else {
      await client.query(
        `INSERT INTO plan_events (
           trip_id, day_index, event_order, event_type, start_time, end_time,
           venue_id, transport_mode, duration_minutes, distance_meters, source, is_mode_overridden
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          trip.id,
          todayRow.day_index,
          order++,
          ev.eventType,
          ev.startTime,
          ev.endTime,
          ev.venueId ?? null,
          ev.transportMode ?? null,
          ev.durationMinutes ?? null,
          ev.distanceMeters ?? null,
          ev.source ?? null,
          Boolean(ev.isModeOverridden),
        ],
      );
    }
  }

  return replan;
}

/**
 * FR-31 – FR-34: Gezi sırasında işaretleme, uzatma, gecikmede yeniden planlama ve erken bitiş.
 */
export async function handleTrackingAction(tripId, userId, payload = {}) {
  const id = Number(tripId);
  const { action, eventId, idempotencyKey } = payload;

  // RR-12: Tekrar gönderilen aynı isteğin ikinci kez kaydedilmemesi
  if (idempotencyKey) {
    const dupRes = await query(
      'SELECT 1 FROM plan_events WHERE trip_id = $1 AND idempotency_key = $2 LIMIT 1',
      [id, String(idempotencyKey)],
    );
    if (dupRes.rowCount > 0) {
      return getTodayView(id, userId, true, { idempotentReplay: true });
    }
  }

  const ctx = await loadInProgressTodayContext(id);
  const { trip, current, todayIso, days, todayRow, events } = ctx;
  const nowMin = getCurrentIstanbulMinutes(current);
  const visits = events.filter((e) => e.event_type === 'visit');

  let replanSummary = null;
  let earlyFinishPrompt = null;
  let shouldNotifyPlanUpdated = false;

  if (action === 'check_in') {
    const targetIdx = visits.findIndex((v) => Number(v.id) === Number(eventId));
    if (targetIdx === -1) throw new AppError(404, 'Ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    const target = visits[targetIdx];
    if (target.visit_status !== 'pending') {
      throw new AppError(400, 'Yalnızca Bekliyor durumundaki ziyaret işaretlenebilir.', {
        code: 'INVALID_VISIT_TRANSITION',
      });
    }

    // FR-31.3: Aynı anda en fazla bir ziyaret Buradayım olabilir
    const activeCheckIn = visits.find((v) => v.visit_status === 'checked_in');
    if (activeCheckIn && !payload.confirmPreviousDeparture) {
      return {
        requiresConfirmation: true,
        previousEventId: Number(activeCheckIn.id),
        previousVenueName: activeCheckIn.name,
        message: `${activeCheckIn.name} ziyaretinden ayrıldınız mı?`,
      };
    }

    // FR-31.4: Sıra atlanırsa aradaki Bekliyor ziyaretler için sor
    const earlierPending = visits.slice(0, targetIdx).filter((v) => v.visit_status === 'pending');
    if (earlierPending.length > 0 && !payload.skipAction) {
      return {
        requiresSkipChoice: true,
        skippedCount: earlierPending.length,
        message: `Aradaki ${earlierPending.length} mekanı atlamak mı, günün sonuna taşımak mı istersiniz?`,
      };
    }

    const plannedStartMin = timeToMinutes(target.start_time);
    const delayMinutes = nowMin - plannedStartMin;

    await withTransaction(async (client) => {
      if (activeCheckIn) {
        await client.query(
          `UPDATE plan_events
           SET visit_status = 'visited', actual_departure_at = $1
           WHERE id = $2`,
          [current, activeCheckIn.id],
        );
      }

      if (earlierPending.length > 0 && payload.skipAction === 'skip') {
        await client.query(
          `UPDATE plan_events
           SET previous_visit_status = 'pending', visit_status = 'skipped'
           WHERE id = ANY($1::bigint[])`,
          [earlierPending.map((e) => e.id)],
        );
      }

      await client.query(
        `UPDATE plan_events
         SET previous_visit_status = 'pending',
             visit_status = 'checked_in',
             actual_arrival_at = $1,
             last_marked_at = $1,
             idempotency_key = $2
         WHERE id = $3`,
        [current, idempotencyKey || null, target.id],
      );

      if (delayMinutes >= BUSINESS_RULES.BR14_REPLAN_DELAY_THRESHOLD_MINUTES || payload.skipAction) {
        const refreshedEventsRes = await client.query(
          `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
                  v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
                  v.season_start, v.season_end, v.special_time_start, v.special_time_end,
                  v.status, v.transport_data_status
           FROM plan_events pe
           LEFT JOIN venues v ON v.id = pe.venue_id
           WHERE pe.trip_id = $1 AND pe.day_index = $2
           ORDER BY pe.event_order ASC`,
          [id, todayRow.day_index],
        );
        const refreshed = refreshedEventsRes.rows;
        const targetPosInEvents = refreshed.findIndex((e) => Number(e.id) === Number(target.id));
        const targetRow = refreshed[targetPosInEvents];
        const newTargetEndMin = nowMin + Number(targetRow.visit_minutes);
        targetRow.start_time = minutesToTime(nowMin);
        targetRow.end_time = minutesToTime(newTargetEndMin);

        let prefix = refreshed.slice(0, targetPosInEvents + 1);
        let remainingPending = refreshed
          .slice(targetPosInEvents + 1)
          .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');

        if (payload.skipAction === 'move_end' && earlierPending.length > 0) {
          const movedIds = new Set(earlierPending.map((e) => Number(e.id)));
          const movedRows = refreshed.filter((e) => movedIds.has(Number(e.id)));
          prefix = prefix.filter((e) => !movedIds.has(Number(e.id)));
          remainingPending = [...remainingPending, ...movedRows];
        }

        const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');
        replanSummary = await applyReplanFromCursor(client, {
          trip,
          todayRow,
          events: refreshed,
          fixedPrefixEvents: prefix,
          remainingPendingRows: remainingPending,
          startFromMin: newTargetEndMin,
          prevVenue: formatVenueRow({ ...targetRow, id: targetRow.venue_id }),
          lunchAlreadyTaken,
        });
        shouldNotifyPlanUpdated = true;
      }
    });
  } else if (action === 'check_out') {
    const targetIdx = visits.findIndex((v) => Number(v.id) === Number(eventId));
    if (targetIdx === -1) throw new AppError(404, 'Ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    const target = visits[targetIdx];
    if (target.visit_status !== 'checked_in') {
      throw new AppError(400, 'Yalnızca Buradayım durumundaki ziyaret için Ayrıldım denebilir.', {
        code: 'INVALID_VISIT_TRANSITION',
      });
    }

    const plannedEndMin = timeToMinutes(target.end_time);
    const diffMin = nowMin - plannedEndMin;

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE plan_events
         SET previous_visit_status = 'checked_in',
             visit_status = 'visited',
             actual_departure_at = $1,
             last_marked_at = $1,
             idempotency_key = $2
         WHERE id = $3`,
        [current, idempotencyKey || null, target.id],
      );

      // FR-33.1 a: Planlanan ayrılıştan en az 15 dk geçse yeniden planla
      if (diffMin >= BUSINESS_RULES.BR14_REPLAN_DELAY_THRESHOLD_MINUTES) {
        const refreshedRes = await client.query(
          `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
                  v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
                  v.season_start, v.season_end, v.special_time_start, v.special_time_end,
                  v.status, v.transport_data_status
           FROM plan_events pe
           LEFT JOIN venues v ON v.id = pe.venue_id
           WHERE pe.trip_id = $1 AND pe.day_index = $2
           ORDER BY pe.event_order ASC`,
          [id, todayRow.day_index],
        );
        const refreshed = refreshedRes.rows;
        const pos = refreshed.findIndex((e) => Number(e.id) === Number(target.id));
        refreshed[pos].end_time = minutesToTime(nowMin);
        const prefix = refreshed.slice(0, pos + 1);
        const remainingPending = refreshed
          .slice(pos + 1)
          .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');

        const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');
        replanSummary = await applyReplanFromCursor(client, {
          trip,
          todayRow,
          events: refreshed,
          fixedPrefixEvents: prefix,
          remainingPendingRows: remainingPending,
          startFromMin: nowMin,
          prevVenue: formatVenueRow({ ...refreshed[pos], id: refreshed[pos].venue_id }),
          lunchAlreadyTaken,
        });
        shouldNotifyPlanUpdated = true;
      }
    });

    // FR-34: En az 15 dk erkense erken bitiş bildirimi
    if (plannedEndMin - nowMin >= BUSINESS_RULES.BR14_EARLY_FINISH_THRESHOLD_MINUTES) {
      const ahead = plannedEndMin - nowMin;
      earlyFinishPrompt = {
        aheadMinutes: ahead,
        message: `Planın ${ahead} dk önündesiniz.`,
      };
    }
  } else if (action === 'skip') {
    const targetIdx = visits.findIndex((v) => Number(v.id) === Number(eventId));
    if (targetIdx === -1) throw new AppError(404, 'Ziyaret bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    const target = visits[targetIdx];
    if (target.visit_status !== 'pending') {
      throw new AppError(400, 'Yalnızca Bekliyor durumundaki ziyaret atlanabilir.', {
        code: 'INVALID_VISIT_TRANSITION',
      });
    }

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE plan_events
         SET previous_visit_status = 'pending',
             visit_status = 'skipped',
             last_marked_at = $1,
             idempotency_key = $2
         WHERE id = $3`,
        [current, idempotencyKey || null, target.id],
      );

      // RR-04 & FR-33.2: Süren ziyaret varsa bitişi, yoksa işlem anı esas alınır
      const refreshedRes = await client.query(
        `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
                v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
                v.season_start, v.season_end, v.special_time_start, v.special_time_end,
                v.status, v.transport_data_status
         FROM plan_events pe
         LEFT JOIN venues v ON v.id = pe.venue_id
         WHERE pe.trip_id = $1 AND pe.day_index = $2
         ORDER BY pe.event_order ASC`,
        [id, todayRow.day_index],
      );
      const refreshed = refreshedRes.rows;
      const pos = refreshed.findIndex((e) => Number(e.id) === Number(target.id));
      const prefix = refreshed.slice(0, pos + 1);
      const remainingPending = refreshed
        .slice(pos + 1)
        .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');

      const activeVisit = prefix.find((e) => e.event_type === 'visit' && e.visit_status === 'checked_in');
      const lastVisited = [...prefix]
        .reverse()
        .find((e) => e.event_type === 'visit' && e.visit_status === 'visited');
      const prevV = activeVisit || lastVisited || null;
      const startCursor = activeVisit ? timeToMinutes(activeVisit.end_time) : nowMin;
      const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');

      replanSummary = await applyReplanFromCursor(client, {
        trip,
        todayRow,
        events: refreshed,
        fixedPrefixEvents: prefix,
        remainingPendingRows: remainingPending,
        startFromMin: startCursor,
        prevVenue: prevV ? formatVenueRow({ ...prevV, id: prevV.venue_id }) : null,
        lunchAlreadyTaken,
      });
      shouldNotifyPlanUpdated = true;
    });
  } else if (action === 'extend') {
    const extraMinutes = Number(payload.extraMinutes);
    if (![15, 30, 60].includes(extraMinutes)) {
      throw new AppError(400, 'Geçersiz uzatma süresi (+15, +30 veya +60 dk).', {
        code: 'INVALID_EXTENSION',
      });
    }
    const target = visits.find((v) => Number(v.id) === Number(eventId));
    if (!target || target.visit_status !== 'checked_in') {
      throw new AppError(400, 'Yalnızca Buradayım durumundaki ziyaret uzatılabilir.', {
        code: 'INVALID_VISIT_TRANSITION',
      });
    }
    const nextDuration = Number(target.visit_minutes) + extraMinutes;
    if (nextDuration > BUSINESS_RULES.BR05_MAX_VISIT_MINUTES) {
      throw new AppError(400, 'Toplam ziyaret süresi 8 saati (480 dk) aşamaz (BR-05).', {
        code: 'MAX_VISIT_DURATION',
      });
    }

    const newEndMin = timeToMinutes(target.start_time) + nextDuration;

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE plan_events
         SET visit_minutes = $1, end_time = $2, last_marked_at = $3, idempotency_key = $4
         WHERE id = $5`,
        [nextDuration, minutesToTime(newEndMin), current, idempotencyKey || null, target.id],
      );

      const refreshedRes = await client.query(
        `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
                v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
                v.season_start, v.season_end, v.special_time_start, v.special_time_end,
                v.status, v.transport_data_status
         FROM plan_events pe
         LEFT JOIN venues v ON v.id = pe.venue_id
         WHERE pe.trip_id = $1 AND pe.day_index = $2
         ORDER BY pe.event_order ASC`,
        [id, todayRow.day_index],
      );
      const refreshed = refreshedRes.rows;
      const pos = refreshed.findIndex((e) => Number(e.id) === Number(target.id));
      const prefix = refreshed.slice(0, pos + 1);
      const remainingPending = refreshed
        .slice(pos + 1)
        .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');
      const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');

      replanSummary = await applyReplanFromCursor(client, {
        trip,
        todayRow,
        events: refreshed,
        fixedPrefixEvents: prefix,
        remainingPendingRows: remainingPending,
        startFromMin: newEndMin,
        prevVenue: formatVenueRow({ ...refreshed[pos], id: refreshed[pos].venue_id }),
        lunchAlreadyTaken,
      });
      shouldNotifyPlanUpdated = true;
    });
  } else if (action === 'pull_forward') {
    // FR-34.2: Kalan programı öne çek
    const lastCompletedIdx = events.reduce(
      (acc, e, idx) =>
        e.event_type === 'visit' && e.visit_status !== 'pending' ? idx : acc,
      -1,
    );
    const prefix = lastCompletedIdx >= 0 ? events.slice(0, lastCompletedIdx + 1) : [];
    const remainingPending = events
      .slice(lastCompletedIdx + 1)
      .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');

    if (remainingPending.length > 0) {
      const lastVisit = [...prefix].reverse().find((e) => e.event_type === 'visit');
      const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');
      await withTransaction(async (client) => {
        replanSummary = await applyReplanFromCursor(client, {
          trip,
          todayRow,
          events,
          fixedPrefixEvents: prefix,
          remainingPendingRows: remainingPending,
          startFromMin: nowMin,
          prevVenue: lastVisit ? formatVenueRow({ ...lastVisit, id: lastVisit.venue_id }) : null,
          lunchAlreadyTaken,
        });
      });
      shouldNotifyPlanUpdated = true;
    }
  } else if (action === 'replan_resolve') {
    // FR-33.3: Yarına taşı (RR-21) | Süreyi kısalt | Plandan çıkar | Yine de devam et
    const { resolution, shortenToMinutes } = payload;
    const target = visits.find((v) => Number(v.id) === Number(eventId));
    if (!target || target.visit_status !== 'pending') {
      throw new AppError(404, 'Çözümlenecek Bekliyor ziyareti bulunamadı.', { code: 'VISIT_NOT_FOUND' });
    }

    if (resolution === 'continue_anyway') {
      await query('UPDATE plan_events SET may_miss = TRUE WHERE id = $1', [target.id]);
    } else if (resolution === 'remove') {
      await withTransaction(async (client) => {
        await client.query('DELETE FROM plan_events WHERE id = $1', [target.id]);
        await client.query(
          `UPDATE trip_list_items SET is_placed = FALSE WHERE trip_id = $1 AND venue_id = $2`,
          [id, target.venue_id],
        );
        const remainingEvents = events.filter((e) => Number(e.id) !== Number(target.id));
        const posInAll = events.findIndex((e) => Number(e.id) === Number(target.id));
        const prefix = remainingEvents.slice(0, posInAll);
        const remainingPending = remainingEvents
          .slice(posInAll)
          .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');
        const prevV = [...prefix].reverse().find((e) => e.event_type === 'visit');
        const startCursor = prevV ? timeToMinutes(prevV.end_time) : nowMin;
        const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');
        replanSummary = await applyReplanFromCursor(client, {
          trip,
          todayRow,
          events: remainingEvents,
          fixedPrefixEvents: prefix,
          remainingPendingRows: remainingPending,
          startFromMin: startCursor,
          prevVenue: prevV ? formatVenueRow({ ...prevV, id: prevV.venue_id }) : null,
          lunchAlreadyTaken,
        });
      });
      shouldNotifyPlanUpdated = true;
    } else if (resolution === 'shorten') {
      const dur = Number(shortenToMinutes);
      if (
        !Number.isInteger(dur) ||
        dur < BUSINESS_RULES.BR05_MIN_VISIT_MINUTES ||
        dur > BUSINESS_RULES.BR05_MAX_VISIT_MINUTES ||
        dur % BUSINESS_RULES.BR05_VISIT_STEP_MINUTES !== 0
      ) {
        throw new AppError(400, "Geçerli bir ziyaret süresi seçin (15'in katı).", {
          code: 'INVALID_VISIT_DURATION',
        });
      }
      await withTransaction(async (client) => {
        await client.query('UPDATE plan_events SET visit_minutes = $1 WHERE id = $2', [
          dur,
          target.id,
        ]);
        const pos = events.findIndex((e) => Number(e.id) === Number(target.id));
        const updatedEvents = events.map((e) =>
          Number(e.id) === Number(target.id) ? { ...e, visit_minutes: dur } : e,
        );
        const prefix = updatedEvents.slice(0, pos);
        const remainingPending = updatedEvents
          .slice(pos)
          .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');
        const prevV = [...prefix].reverse().find((e) => e.event_type === 'visit');
        const startCursor = prevV ? timeToMinutes(prevV.end_time) : timeToMinutes(target.start_time);
        const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');
        replanSummary = await applyReplanFromCursor(client, {
          trip,
          todayRow,
          events: updatedEvents,
          fixedPrefixEvents: prefix,
          remainingPendingRows: remainingPending,
          startFromMin: startCursor,
          prevVenue: prevV ? formatVenueRow({ ...prevV, id: prevV.venue_id }) : null,
          lunchAlreadyTaken,
        });
      });
      shouldNotifyPlanUpdated = true;
    } else if (resolution === 'move_tomorrow') {
      const tomorrowRow = days.find((d) => d.day_index === todayRow.day_index + 1);
      if (!tomorrowRow) {
        throw new AppError(400, 'Ertesi gezi günü bulunmuyor.', { code: 'NO_TOMORROW' });
      }
      const tomVisitsRes = await query(
        `SELECT pe.*, v.*
         FROM plan_events pe
         INNER JOIN venues v ON v.id = pe.venue_id
         WHERE pe.trip_id = $1 AND pe.day_index = $2 AND pe.event_type = 'visit'
         ORDER BY pe.event_order ASC`,
        [id, tomorrowRow.day_index],
      );
      if (tomVisitsRes.rowCount > BUSINESS_RULES.BR04_MOVE_TO_TOMORROW_MAX_EXISTING_VISITS) {
        throw new AppError(400, 'Ertesi günde en fazla 7 ziyaret olabilir (BR-04 / RR-21).', {
          code: 'TOMORROW_FULL',
        });
      }
      const venueObj = formatVenueRow({ ...target, id: target.venue_id });
      const getTransition = await buildTransitionResolver(trip.city);
      const tomSim = scheduleDay({
        dayIndex: tomorrowRow.day_index,
        isoDate: toIsoDate(tomorrowRow.trip_date),
        startTime: tomorrowRow.custom_start_time || trip.daily_start_time,
        endTime: tomorrowRow.custom_end_time || trip.daily_end_time,
        visits: [
          ...tomVisitsRes.rows.map((r) => ({
            venue: formatVenueRow({ ...r, id: r.venue_id }),
            visitMinutes: Number(r.visit_minutes),
          })),
          { venue: venueObj, visitMinutes: Number(target.visit_minutes) },
        ],
        defaultTransportMode: trip.transport_mode,
        lunchConfig: {
          enabled: tomorrowRow.lunch_enabled,
          durationMinutes: tomorrowRow.lunch_duration_minutes,
        },
        getTransition,
      });
      if (!tomSim.isValid) {
        throw new AppError(400, 'Bu ziyaret ertesi günün kurallarına uymuyor.', {
          code: 'TOMORROW_INVALID',
        });
      }

      await withTransaction(async (client) => {
        await client.query(
          `UPDATE plan_events
           SET day_index = $1, event_order = 999
           WHERE id = $2`,
          [tomorrowRow.day_index, target.id],
        );
        await persistScheduledDays(id, client);
      });
      shouldNotifyPlanUpdated = true;
    } else {
      throw new AppError(400, 'Geçersiz çözüm seçimi.', { code: 'INVALID_RESOLUTION' });
    }
  } else if (action === 'undo') {
    // FR-31.5 & RR-18: Aynı gezi gününde ve en geç 5 dk içinde son işaretlemeyi geri al
    const marked = visits
      .filter((e) => e.last_marked_at && toIsoDate(e.last_marked_at) === todayIso)
      .sort((a, b) => new Date(b.last_marked_at).getTime() - new Date(a.last_marked_at).getTime());

    if (marked.length === 0) {
      throw new AppError(400, 'Geri alınabilecek bir işaretleme bulunamadı.', {
        code: 'NOTHING_TO_UNDO',
      });
    }
    const latest = marked[0];
    const diffMs = current.getTime() - new Date(latest.last_marked_at).getTime();
    if (diffMs > BUSINESS_RULES.BR19_UNDO_CHECKIN_MAX_MINUTES * 60 * 1000) {
      throw new AppError(400, 'Son işaretleme üzerinden 5 dakikadan fazla süre geçtiği için geri alınamaz.', {
        code: 'UNDO_WINDOW_EXPIRED',
      });
    }

    const prevStatus = latest.previous_visit_status || 'pending';
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE plan_events
         SET visit_status = $1,
             actual_arrival_at = CASE WHEN $2::boolean THEN NULL ELSE actual_arrival_at END,
             actual_departure_at = CASE WHEN $3::boolean THEN NULL ELSE actual_departure_at END,
             last_marked_at = NULL,
             previous_visit_status = NULL
         WHERE id = $4`,
        [
          prevStatus,
          prevStatus === 'pending',
          prevStatus === 'pending' || prevStatus === 'checked_in',
          latest.id,
        ],
      );

      const refreshedRes = await client.query(
        `SELECT pe.*, v.name, v.city, v.category, v.latitude, v.longitude,
                v.opening_hours, v.default_visit_minutes, v.ticket_price_tl,
                v.season_start, v.season_end, v.special_time_start, v.special_time_end,
                v.status, v.transport_data_status
         FROM plan_events pe
         LEFT JOIN venues v ON v.id = pe.venue_id
         WHERE pe.trip_id = $1 AND pe.day_index = $2
         ORDER BY pe.event_order ASC`,
        [id, todayRow.day_index],
      );
      const refreshed = refreshedRes.rows;
      const pos = refreshed.findIndex((e) => Number(e.id) === Number(latest.id));
      const prefix = refreshed.slice(0, pos);
      const remainingPending = refreshed
        .slice(pos)
        .filter((e) => e.event_type === 'visit' && e.visit_status === 'pending');
      const prevV = [...prefix].reverse().find((e) => e.event_type === 'visit');
      const startCursor = prevV
        ? timeToMinutes(prevV.end_time)
        : timeToMinutes(todayRow.custom_start_time || trip.daily_start_time);
      const lunchAlreadyTaken = prefix.some((e) => e.event_type === 'lunch');

      replanSummary = await applyReplanFromCursor(client, {
        trip,
        todayRow,
        events: refreshed,
        fixedPrefixEvents: prefix,
        remainingPendingRows: remainingPending,
        startFromMin: startCursor,
        prevVenue: prevV ? formatVenueRow({ ...prevV, id: prevV.venue_id }) : null,
        lunchAlreadyTaken,
      });
      shouldNotifyPlanUpdated = true;
    });
  } else {
    throw new AppError(400, 'Geçersiz takip işlemi.', { code: 'INVALID_TRACKING_ACTION' });
  }

  if (shouldNotifyPlanUpdated) {
    await notifyTripMembers(id, userId, {
      type: NOTIFICATION_TYPES.PLAN_UPDATED,
      message: `"${trip.name}" gezisinin bugünkü planı güncellendi.`,
    });
  }

  return getTodayView(id, userId, true, {
    replanSummary,
    earlyFinishPrompt,
  });
}

/**
 * FR-35: Konuma göre varış sorusu (150m doğrusal yakınlık).
 */
export async function checkProximity(tripId, userId, { latitude, longitude }) {
  const id = Number(tripId);
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { askArrival: false };
  }

  const locRes = await query(
    `SELECT is_sharing FROM trip_locations
     WHERE trip_id = $1 AND user_id = $2 AND is_sharing = TRUE AND hidden_at IS NULL`,
    [id, userId],
  );
  if (locRes.rowCount === 0) {
    return { askArrival: false };
  }

  const ctx = await loadInProgressTodayContext(id);
  const nextPending = ctx.events.find(
    (e) => e.event_type === 'visit' && e.visit_status === 'pending',
  );
  if (!nextPending) {
    return { askArrival: false };
  }

  const distanceMeters = haversineDistanceMeters(
    lat,
    lng,
    Number(nextPending.latitude),
    Number(nextPending.longitude),
  );

  if (distanceMeters <= SYSTEM_LIMITS.PROXIMITY_ARRIVAL_RADIUS_METERS) {
    return {
      askArrival: true,
      eventId: Number(nextPending.id),
      venueName: nextPending.name,
      distanceMeters: Math.round(distanceMeters),
      message: `${nextPending.name}'e vardınız mı?`,
    };
  }

  return { askArrival: false, distanceMeters: Math.round(distanceMeters) };
}
