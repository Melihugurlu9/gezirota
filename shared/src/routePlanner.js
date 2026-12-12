/**
 * M3 Gün Zamanlama, Kural Denetimi (FR-18), Çözüm Önerileri ve Deterministik Otomatik Rota (FR-15)
 * SRS v1.1 & Requirements Review v1.1 (BR-03 – BR-11, RR-06, RR-10, RR-11, RR-22)
 */

import { BUSINESS_RULES, TRANSPORT_MODES } from './businessRules.js';
import { formatDurationMinutes } from './locale.js';
import { roundOccupancy } from './rounding.js';
import {
  BR10_AVERAGE_EXPLANATION,
  checkVisitConstraints,
  getDayKeyFromIsoDate,
  isDateInSeason,
  minutesToTime,
  timeToMinutes,
} from './venueValidation.js';

/**
 * BR-11: Gün için öğle molasının otomatik eklenip eklenmeyeceğini ve süresini belirler.
 */
export function resolveLunchSettings(dayStartMin, dayEndMin, lunchConfig = {}) {
  const dayLength = dayEndMin - dayStartMin;
  const coversLunchWindow =
    dayLength > BUSINESS_RULES.BR11_MIN_DAY_LENGTH_FOR_LUNCH_MINUTES &&
    dayStartMin <= BUSINESS_RULES.BR11_WINDOW_START_MINUTES &&
    dayEndMin >= BUSINESS_RULES.BR11_WINDOW_END_MINUTES;

  let enabled;
  if (lunchConfig?.enabled === false) {
    enabled = false;
  } else if (lunchConfig?.enabled === true) {
    enabled = true;
  } else {
    enabled = coversLunchWindow;
  }

  const durationMinutes =
    Number.isInteger(lunchConfig?.durationMinutes) &&
    lunchConfig.durationMinutes >= BUSINESS_RULES.BR11_MIN_DURATION_MINUTES &&
    lunchConfig.durationMinutes <= BUSINESS_RULES.BR11_MAX_DURATION_MINUTES &&
    lunchConfig.durationMinutes % BUSINESS_RULES.BR11_STEP_MINUTES === 0
      ? lunchConfig.durationMinutes
      : BUSINESS_RULES.BR11_DEFAULT_DURATION_MINUTES;

  return { enabled, durationMinutes };
}

/**
 * Verilen gün ve ziyaret listesi için sıra koruyarak saatleri, geçişleri, beklemeyi,
 * öğle molasını, uygunluk ihlallerini ve uyarıları hesaplar (FR-15, FR-16, FR-17, FR-18).
 *
 * @param {object} params
 * @param {number} params.dayIndex
 * @param {string} params.isoDate YYYY-MM-DD
 * @param {string} params.startTime SS:DD
 * @param {string} params.endTime SS:DD
 * @param {Array} params.visits [{ venue, visitMinutes, transitionModeOverride, isModeOverridden, visitStatus, listItemId }]
 * @param {string} params.defaultTransportMode
 * @param {{ enabled?: boolean|null, durationMinutes?: number|null }} [params.lunchConfig]
 * @param {(fromVenueId: number, toVenueId: number, mode: string) => object} params.getTransition
 */
export function scheduleDay({
  dayIndex,
  isoDate,
  startTime,
  endTime,
  visits = [],
  defaultTransportMode,
  lunchConfig = {},
  getTransition,
}) {
  const dayStartMin = timeToMinutes(startTime);
  const dayEndMin = timeToMinutes(endTime);
  const daySpan = dayEndMin - dayStartMin;

  if (!visits || visits.length === 0) {
    return {
      dayIndex,
      isoDate,
      startTime,
      endTime,
      events: [],
      visitCount: 0,
      totalTransitionMinutes: 0,
      averageTransitionCount: 0,
      occupancyPercent: 0,
      isValid: true,
      issues: [],
      warnings: [],
      roadDataMissing: false,
      missingRoadPair: null,
    };
  }

  const lunch = resolveLunchSettings(dayStartMin, dayEndMin, lunchConfig);
  const events = [];
  const issues = [];
  const warnings = [];
  const warningKeys = new Set();

  const addWarning = (code, message) => {
    if (warningKeys.has(`${code}:${message}`)) return;
    warningKeys.add(`${code}:${message}`);
    warnings.push({ code, message });
  };

  let cursor = dayStartMin;
  let lunchPlaced = !lunch.enabled;
  let totalTransitionMinutes = 0;
  let averageTransitionCount = 0;
  let roadDataMissing = false;
  let missingRoadPair = null;

  const maybePlaceLunch = () => {
    if (lunchPlaced) return;
    if (cursor >= BUSINESS_RULES.BR11_WINDOW_START_MINUTES) {
      const lunchStart = cursor;
      const lunchEnd = lunchStart + lunch.durationMinutes;
      events.push({
        eventOrder: events.length + 1,
        eventType: 'lunch',
        startTime: minutesToTime(lunchStart),
        endTime: minutesToTime(lunchEnd),
        durationMinutes: lunch.durationMinutes,
      });
      if (
        lunchStart < BUSINESS_RULES.BR11_WINDOW_START_MINUTES ||
        lunchEnd > BUSINESS_RULES.BR11_WINDOW_END_MINUTES
      ) {
        addWarning('BR11_LUNCH_OUTSIDE_WINDOW', 'Öğle molası 12:00–14:00 aralığının dışına taştı.');
      }
      cursor = lunchEnd;
      lunchPlaced = true;
    }
  };

  // Saat tam 12:00'de başlayan günler için (RR-22)
  maybePlaceLunch();

  for (let i = 0; i < visits.length; i += 1) {
    const item = visits[i];
    const venue = item.venue;
    const visitMinutes = Number(item.visitMinutes ?? venue.defaultVisitMinutes);
    const visitStatus = item.visitStatus || 'pending';

    // 1. Ardışık ziyaretler arası geçiş (FR-15.2 d)
    if (i > 0) {
      const prevVenue = visits[i - 1].venue;
      const mode =
        item.isModeOverridden && item.transitionModeOverride
          ? item.transitionModeOverride
          : defaultTransportMode;

      const transition = getTransition(prevVenue.id, venue.id, mode);
      if (!transition || transition.available === false) {
        roadDataMissing = true;
        missingRoadPair = { fromVenueName: prevVenue.name, toVenueName: venue.name };
        issues.push({
          type: 'NO_ROAD_DATA',
          venueId: venue.id,
          visitPosition: i,
          message: `${prevVenue.name} → ${venue.name} için yol verisi yok.`,
        });
      } else {
        const tStart = cursor;
        const tEnd = tStart + transition.durationMinutes;
        totalTransitionMinutes += transition.durationMinutes;
        if (transition.source === 'average') {
          averageTransitionCount += 1;
          addWarning('BR10_AVERAGE_TRANSIT', `${prevVenue.name} → ${venue.name}: ${BR10_AVERAGE_EXPLANATION}`);
        }
        if (mode === TRANSPORT_MODES.WALKING && transition.durationMinutes > BUSINESS_RULES.BR08_LONG_WALK_THRESHOLD_MINUTES) {
          addWarning(
            'BR08_LONG_WALK',
            `${prevVenue.name} → ${venue.name} yürüyüşü ${transition.durationMinutes} dk sürüyor (30 dk üzeri).`,
          );
        }

        events.push({
          eventOrder: events.length + 1,
          eventType: 'transition',
          startTime: minutesToTime(tStart),
          endTime: minutesToTime(tEnd),
          venueId: venue.id,
          transportMode: mode,
          isModeOverridden: Boolean(item.isModeOverridden),
          durationMinutes: transition.durationMinutes,
          parkingMinutes: transition.parkingMinutes || 0,
          distanceMeters: transition.distanceMeters,
          source: transition.source,
          longWalkSuggestion: transition.longWalkSuggestion || null,
        });
        cursor = tEnd;
        maybePlaceLunch();
      }
    }

    // 2. Açılış / özel saat öncesi Bekleme (FR-15.2 e, BR-06)
    const dayKey = getDayKeyFromIsoDate(isoDate);
    const dayHours = venue.openingHours?.[dayKey];
    let effectiveOpenMin = null;
    if (dayHours && !dayHours.closed) {
      effectiveOpenMin = timeToMinutes(dayHours.open);
    }
    if (venue.specialTimeStart) {
      const spOpen = timeToMinutes(venue.specialTimeStart);
      if (spOpen !== null && (effectiveOpenMin === null || spOpen > effectiveOpenMin)) {
        effectiveOpenMin = spOpen;
      }
    }

    if (effectiveOpenMin !== null && cursor < effectiveOpenMin) {
      const waitMinutes = effectiveOpenMin - cursor;
      events.push({
        eventOrder: events.length + 1,
        eventType: 'wait',
        startTime: minutesToTime(cursor),
        endTime: minutesToTime(effectiveOpenMin),
        venueId: venue.id,
        durationMinutes: waitMinutes,
      });
      cursor = effectiveOpenMin;
      maybePlaceLunch();
    }

    // 3. Ziyaret etkinliği
    const vStart = cursor;
    const vEnd = vStart + visitMinutes;
    const vStartStr = minutesToTime(vStart);
    const vEndStr = minutesToTime(vEnd);

    if (venue.status === 'passive') {
      addWarning('FR10_PASSIVE_VENUE', `${venue.name} (Bu mekan artık aktif değil).`);
    }

    const constraintCheck = checkVisitConstraints({
      isoDate,
      startTime: vStartStr,
      endTime: vEndStr,
      openingHours: venue.openingHours,
      seasonStart: venue.seasonStart,
      seasonEnd: venue.seasonEnd,
      specialTimeStart: venue.specialTimeStart,
      specialTimeEnd: venue.specialTimeEnd,
    });

    if (!constraintCheck.valid) {
      for (const msg of constraintCheck.issues) {
        issues.push({
          type: 'VENUE_CONSTRAINT',
          venueId: venue.id,
          venueName: venue.name,
          visitPosition: i,
          visitStartMin: vStart,
          visitMinutes,
          message: `${venue.name}: ${msg}`,
        });
      }
    }

    events.push({
      eventOrder: events.length + 1,
      eventType: 'visit',
      startTime: vStartStr,
      endTime: vEndStr,
      venueId: venue.id,
      venueName: venue.name,
      venueCategory: venue.category,
      venueStatus: venue.status,
      ticketPriceTl: Number(venue.ticketPriceTl || 0),
      visitMinutes,
      visitStatus,
      listItemId: item.listItemId ?? null,
    });

    cursor = vEnd;
    maybePlaceLunch();
  }

  // 4. Gün kapasitesi aşımı kontrolü (BR-03)
  if (cursor > dayEndMin) {
    const overflowMinutes = cursor - dayEndMin;
    const lastVisitIdx = visits.length - 1;
    const lastVisitEvent = [...events].reverse().find((e) => e.eventType === 'visit');
    issues.push({
      type: 'DAY_CAPACITY_EXCEEDED',
      venueId: lastVisitEvent?.venueId ?? null,
      venueName: lastVisitEvent?.venueName ?? null,
      visitPosition: lastVisitIdx,
      visitStartMin: lastVisitEvent ? timeToMinutes(lastVisitEvent.startTime) : null,
      visitMinutes: lastVisitEvent?.visitMinutes ?? null,
      overflowMinutes,
      message: `${dayIndex}. gün zaman aralığınızı ${formatDurationMinutes(overflowMinutes)} aşıyor.`,
    });
  }

  const occupancyPercent =
    daySpan > 0 ? roundOccupancy(((cursor - dayStartMin) / daySpan) * 100) : 0;

  return {
    dayIndex,
    isoDate,
    startTime,
    endTime,
    events,
    visitCount: visits.length,
    totalTransitionMinutes,
    averageTransitionCount,
    occupancyPercent,
    isValid: issues.length === 0,
    issues,
    warnings,
    roadDataMissing,
    missingRoadPair,
  };
}

/**
 * FR-18.1: "Günü uygunsuz yapan" ihlaller için çözüm düğmelerini hesaplar:
 *  - Başka güne taşı: mekanın uygun olduğu ve taşındığında Uygun kalacak günler
 *  - Ziyaret süresini kısalt: 15'in katı (>= 15 dk) sığacak en uzun süre
 *  - Plandan çıkar
 */
export function computeResolutionsForDay({
  dayIndex,
  days,
  daySchedules,
  defaultTransportMode,
  getTransition,
}) {
  const currentSchedule = daySchedules.find((d) => d.dayIndex === dayIndex);
  if (!currentSchedule || currentSchedule.isValid) return [];

  const currentVisits = days.find((d) => d.dayIndex === dayIndex)?.visits || [];
  const resolutions = [];

  for (const issue of currentSchedule.issues) {
    if (issue.visitPosition === undefined || issue.visitPosition === null) continue;
    const targetVisit = currentVisits[issue.visitPosition];
    if (!targetVisit) continue;

    // 1. Başka güne taşı
    const moveToDays = [];
    for (const candidateDay of days) {
      if (candidateDay.dayIndex === dayIndex) continue;
      if ((candidateDay.visits?.length || 0) >= BUSINESS_RULES.BR04_MAX_VISITS_PER_DAY) continue;
      // Aynı mekan bir günde en fazla bir kez ziyaret edilir (FR-25.5)
      if (candidateDay.visits.some((v) => v.venue.id === targetVisit.venue.id)) continue;

      const simulated = scheduleDay({
        dayIndex: candidateDay.dayIndex,
        isoDate: candidateDay.isoDate,
        startTime: candidateDay.startTime,
        endTime: candidateDay.endTime,
        visits: [...candidateDay.visits, targetVisit],
        defaultTransportMode,
        lunchConfig: candidateDay.lunchConfig,
        getTransition,
      });

      if (simulated.isValid) {
        moveToDays.push({ dayIndex: candidateDay.dayIndex, isoDate: candidateDay.isoDate });
      }
    }

    // 2. Ziyaret süresini kısalt (15'in katı, >= 15 dk ve < mevcut süre, günü Uygun yapan en uzun süre)
    let shortenToMinutes = null;
    const currentDur = Number(targetVisit.visitMinutes ?? targetVisit.venue.defaultVisitMinutes);
    for (
      let cand = currentDur - BUSINESS_RULES.BR05_VISIT_STEP_MINUTES;
      cand >= BUSINESS_RULES.BR05_MIN_VISIT_MINUTES;
      cand -= BUSINESS_RULES.BR05_VISIT_STEP_MINUTES
    ) {
      const clonedVisits = currentVisits.map((v, idx) =>
        idx === issue.visitPosition ? { ...v, visitMinutes: cand } : v,
      );
      const dayMeta = days.find((d) => d.dayIndex === dayIndex);
      const simulated = scheduleDay({
        dayIndex,
        isoDate: dayMeta.isoDate,
        startTime: dayMeta.startTime,
        endTime: dayMeta.endTime,
        visits: clonedVisits,
        defaultTransportMode,
        lunchConfig: dayMeta.lunchConfig,
        getTransition,
      });
      if (simulated.isValid) {
        shortenToMinutes = cand;
        break;
      }
    }

    resolutions.push({
      issueMessage: issue.message,
      venueId: targetVisit.venue.id,
      venueName: targetVisit.venue.name,
      visitPosition: issue.visitPosition,
      moveToDays,
      shortenToMinutes,
      canRemove: true,
    });
  }

  return resolutions;
}

/**
 * Bir mekanın en az bir günün günlük zaman aralığıyla açılış/özel saatinin çakışıp çakışmadığını kontrol eder.
 */
function canVenueEverFitAnyDay(venue, days) {
  for (const day of days) {
    if (!isDateInSeason(day.isoDate, venue.seasonStart, venue.seasonEnd)) continue;
    const dayKey = getDayKeyFromIsoDate(day.isoDate);
    const hours = venue.openingHours?.[dayKey];
    if (!hours || hours.closed) continue;

    const dayStartMin = timeToMinutes(day.startTime);
    const dayEndMin = timeToMinutes(day.endTime);
    let openMin = timeToMinutes(hours.open);
    let closeMin = timeToMinutes(hours.close);

    if (venue.specialTimeStart && venue.specialTimeEnd) {
      const spStart = timeToMinutes(venue.specialTimeStart);
      const spEnd = timeToMinutes(venue.specialTimeEnd);
      if (spStart !== null) openMin = Math.max(openMin, spStart);
      if (spEnd !== null) closeMin = Math.min(closeMin, spEnd);
    }

    const overlapStart = Math.max(dayStartMin, openMin);
    const overlapEnd = Math.min(dayEndMin, closeMin);
    if (overlapEnd - overlapStart >= venue.defaultVisitMinutes) {
      return true;
    }
  }
  return false;
}

/**
 * FR-15: Deterministik Otomatik Rota Oluşturma
 * - Aynı girdiyle her zaman aynı plan üretilir (FR-15.3).
 * - Kalite alt sınırı (FR-15.4): Her gün için toplam geçiş süresi, eklenme sırası (position) ile oluşan
 *   geçerli sıralamanın toplam geçiş süresinden fazla olamaz.
 * - Yerleştirilemeyen mekanlar için FR-15.5 nedenlerini üretir.
 */
export function generateAutoRoute({
  days,
  tripListVenues,
  defaultTransportMode,
  getTransition,
}) {
  const sortedByPosition = [...tripListVenues].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.venue.id - b.venue.id;
  });

  const dayBuckets = days.map((d) => ({
    ...d,
    visits: [],
  }));

  const unplaced = [];
  const placeableCandidates = [];

  for (const item of sortedByPosition) {
    if (!canVenueEverFitAnyDay(item.venue, days)) {
      unplaced.push({
        venueId: item.venue.id,
        venueName: item.venue.name,
        position: item.position,
        reason:
          'Açık olduğu saatler günlük zaman aralığınızla çakışmıyor (ilgili günün zaman aralığını düzenleyebilirsiniz).',
      });
    } else {
      placeableCandidates.push(item);
    }
  }

  // En kısıtlı mekanlara öncelik ver (özel saatli ve az güne uygun olanlar önce; eşitlikte position ASC)
  const orderedForPlacement = [...placeableCandidates].sort((a, b) => {
    const aSpecial = a.venue.specialTimeStart ? 0 : 1;
    const bSpecial = b.venue.specialTimeStart ? 0 : 1;
    if (aSpecial !== bSpecial) return aSpecial - bSpecial;

    const aFitCount = days.filter((d) => canVenueEverFitAnyDay(a.venue, [d])).length;
    const bFitCount = days.filter((d) => canVenueEverFitAnyDay(b.venue, [d])).length;
    if (aFitCount !== bFitCount) return aFitCount - bFitCount;

    if (a.position !== b.position) return a.position - b.position;
    return a.venue.id - b.venue.id;
  });

  for (const item of orderedForPlacement) {
    const visitEntry = {
      venue: item.venue,
      visitMinutes: item.venue.defaultVisitMinutes,
      transitionModeOverride: null,
      isModeOverridden: false,
      visitStatus: 'pending',
      listItemId: item.listItemId ?? null,
      position: item.position,
    };

    let bestChoice = null;
    let sawRoadMissing = false;
    let sawEightLimit = false;

    for (let dIdx = 0; dIdx < dayBuckets.length; dIdx += 1) {
      const bucket = dayBuckets[dIdx];
      if (bucket.visits.length >= BUSINESS_RULES.BR04_MAX_VISITS_PER_DAY) {
        sawEightLimit = true;
        continue;
      }

      const currentSim = scheduleDay({
        dayIndex: bucket.dayIndex,
        isoDate: bucket.isoDate,
        startTime: bucket.startTime,
        endTime: bucket.endTime,
        visits: bucket.visits,
        defaultTransportMode,
        lunchConfig: bucket.lunchConfig,
        getTransition,
      });

      for (let pos = 0; pos <= bucket.visits.length; pos += 1) {
        const candidateVisits = [
          ...bucket.visits.slice(0, pos),
          visitEntry,
          ...bucket.visits.slice(pos),
        ];

        const sim = scheduleDay({
          dayIndex: bucket.dayIndex,
          isoDate: bucket.isoDate,
          startTime: bucket.startTime,
          endTime: bucket.endTime,
          visits: candidateVisits,
          defaultTransportMode,
          lunchConfig: bucket.lunchConfig,
          getTransition,
        });

        if (sim.roadDataMissing) {
          sawRoadMissing = true;
          continue;
        }

        if (!sim.isValid) continue;

        const deltaTransition = sim.totalTransitionMinutes - currentSim.totalTransitionMinutes;
        if (
          !bestChoice ||
          deltaTransition < bestChoice.deltaTransition ||
          (deltaTransition === bestChoice.deltaTransition && dIdx < bestChoice.dIdx) ||
          (deltaTransition === bestChoice.deltaTransition &&
            dIdx === bestChoice.dIdx &&
            pos < bestChoice.pos)
        ) {
          bestChoice = { dIdx, pos, deltaTransition, candidateVisits };
        }
      }
    }

    if (bestChoice) {
      dayBuckets[bestChoice.dIdx].visits = bestChoice.candidateVisits;
    } else {
      let reason = 'Günlerde yer kalmadı';
      if (sawRoadMissing) {
        reason = 'Yol verisi yok';
      } else if (sawEightLimit && dayBuckets.every((b) => b.visits.length >= BUSINESS_RULES.BR04_MAX_VISITS_PER_DAY)) {
        reason = 'Günlük 8 mekan sınırı';
      }
      unplaced.push({
        venueId: item.venue.id,
        venueName: item.venue.name,
        position: item.position,
        reason,
      });
    }
  }

  // FR-15.4: Kalite alt sınırı garantisi
  // Her gün için o güne atanan mekanların eklenme sırasıyla (position ASC) dizilimi geçerliyse
  // ve toplam geçiş süresi daha kısaysa onu kullan.
  const schedules = dayBuckets.map((bucket) => {
    const optSchedule = scheduleDay({
      dayIndex: bucket.dayIndex,
      isoDate: bucket.isoDate,
      startTime: bucket.startTime,
      endTime: bucket.endTime,
      visits: bucket.visits,
      defaultTransportMode,
      lunchConfig: bucket.lunchConfig,
      getTransition,
    });

    if (bucket.visits.length > 1) {
      const insertionOrdered = [...bucket.visits].sort((a, b) => a.position - b.position);
      const baselineSchedule = scheduleDay({
        dayIndex: bucket.dayIndex,
        isoDate: bucket.isoDate,
        startTime: bucket.startTime,
        endTime: bucket.endTime,
        visits: insertionOrdered,
        defaultTransportMode,
        lunchConfig: bucket.lunchConfig,
        getTransition,
      });

      if (
        baselineSchedule.isValid &&
        baselineSchedule.totalTransitionMinutes < optSchedule.totalTransitionMinutes
      ) {
        bucket.visits = insertionOrdered;
        return baselineSchedule;
      }
    }

    return optSchedule;
  });

  return {
    dayBuckets,
    schedules,
    unplaced,
  };
}
