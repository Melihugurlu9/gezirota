/**
 * M6 Gezi Takibi, M7 Grup Gezisi ve M8 Değerlendirme Saf Yardımcıları
 * SRS v1.1 (FR-31 – FR-48, BR-14 – BR-18, RR-04, RR-09, RR-21)
 */

import {
  AGE_GROUPS,
  BUSINESS_RULES,
  SYSTEM_LIMITS,
} from './businessRules.js';
import { resolveLunchSettings } from './routePlanner.js';
import {
  checkVisitConstraints,
  getDayKeyFromIsoDate,
  minutesToTime,
  timeToMinutes,
} from './venueValidation.js';

/**
 * FR-35: İki koordinat arasındaki doğrusal mesafe (metre).
 * Yalnızca 150m yakınlık varış sorusu için kullanılır; ulaşım süresi hesabında kullanılmaz.
 */
export function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * FR-43.2: Sohbet mesajı doğrulaması (trim sonrası 1–500 karakter).
 */
export function validateChatMessage(raw) {
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Mesaj metni 1–500 karakter arasında olmalıdır.' };
  }
  const trimmed = raw.trim();
  if (
    trimmed.length < SYSTEM_LIMITS.CHAT_MESSAGE_MIN_LENGTH ||
    trimmed.length > SYSTEM_LIMITS.CHAT_MESSAGE_MAX_LENGTH
  ) {
    return { valid: false, error: 'Mesaj metni 1–500 karakter arasında olmalıdır.' };
  }
  return { valid: true, text: trimmed };
}

/**
 * FR-47.2 & BR-15: Puan (1–5 tam sayı) ve yorum (boş veya 10–500 karakter) doğrulaması.
 */
export function validateReviewInput({ rating, comment } = {}) {
  const fieldErrors = {};
  const parsedRating = Number(rating);
  if (
    !Number.isInteger(parsedRating) ||
    parsedRating < BUSINESS_RULES.BR15_MIN_RATING ||
    parsedRating > BUSINESS_RULES.BR15_MAX_RATING
  ) {
    fieldErrors.rating = 'Puan 1 ile 5 arasında tam sayı olmalıdır.';
  }

  const trimmedComment = typeof comment === 'string' ? comment.trim() : '';
  if (
    trimmedComment.length > 0 &&
    (trimmedComment.length < BUSINESS_RULES.BR15_MIN_REVIEW_LENGTH ||
      trimmedComment.length > BUSINESS_RULES.BR15_MAX_REVIEW_LENGTH)
  ) {
    fieldErrors.comment = 'Yorum metni boş bırakılabilir veya 10–500 karakter olmalıdır.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      rating: parsedRating,
      comment: trimmedComment || null,
    },
  };
}

/**
 * FR-39.1 & BR-17: Katılma isteği doğrulaması.
 */
export function validateJoinRequestInput({ ageGroup, isStudent, note } = {}) {
  const fieldErrors = {};
  if (!AGE_GROUPS.includes(ageGroup)) {
    fieldErrors.ageGroup = 'Geçerli bir yaş grubu seçin.';
  }
  const trimmedNote = typeof note === 'string' ? note.trim() : '';
  if (trimmedNote.length > BUSINESS_RULES.BR17_NOTE_MAX_LENGTH) {
    fieldErrors.note = `Not en fazla ${BUSINESS_RULES.BR17_NOTE_MAX_LENGTH} karakter olabilir.`;
  }
  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      ageGroup,
      isStudent: Boolean(isStudent),
      note: trimmedNote || null,
    },
  };
}

/**
 * FR-44.1: Buluşma noktası doğrulaması.
 */
export function validateMeetingPointInput({ latitude, longitude, meetingTime, note } = {}) {
  const fieldErrors = {};
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    fieldErrors.latitude = 'Geçerli bir enlem seçin.';
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    fieldErrors.longitude = 'Geçerli bir boylam seçin.';
  }
  if (timeToMinutes(meetingTime) === null) {
    fieldErrors.meetingTime = 'Buluşma saati SS:DD biçiminde olmalıdır.';
  }
  const trimmedNote = typeof note === 'string' ? note.trim() : '';
  if (trimmedNote.length > SYSTEM_LIMITS.MEETING_POINT_NOTE_MAX_LENGTH) {
    fieldErrors.note = `Açıklama en fazla ${SYSTEM_LIMITS.MEETING_POINT_NOTE_MAX_LENGTH} karakter olabilir.`;
  }
  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      latitude: lat,
      longitude: lng,
      meetingTime,
      note: trimmedNote,
    },
  };
}

/**
 * FR-33.2: Gecikme veya atlama sonrasında bugünün kalan ziyaretlerini yeniden zamanlar.
 * - Kalan ziyaretlerin sırasını korur.
 * - 14:00'ten sonra başlayacak öğle molasını kaldırır ve lunchRemoved=true döner.
 * - Kapanışa yetişmeyen veya gün bitişini aşan ziyaretleri conflictVisits içinde bildirir.
 */
export function computeRemainingReplan({
  remainingVisits = [],
  startFromMin,
  dayStartMin,
  dayEndMin,
  isoDate,
  defaultTransportMode,
  lunchConfig = {},
  lunchAlreadyTaken = false,
  prevVenue = null,
  getTransition,
}) {
  const lunch = resolveLunchSettings(dayStartMin, dayEndMin, lunchConfig);
  let lunchPlaced = !lunch.enabled || lunchAlreadyTaken;
  let lunchRemoved = false;
  let cursor = startFromMin;

  const events = [];
  const conflictVisits = [];

  const maybePlaceLunch = () => {
    if (lunchPlaced) return;
    if (cursor >= BUSINESS_RULES.BR11_WINDOW_START_MINUTES) {
      // FR-33.2: 14:00'ten sonra başlayacak mola kaldırılıp bildirilir
      if (cursor > BUSINESS_RULES.BR11_WINDOW_END_MINUTES) {
        lunchPlaced = true;
        lunchRemoved = true;
        return;
      }
      const lunchStart = cursor;
      const lunchEnd = lunchStart + lunch.durationMinutes;
      events.push({
        eventType: 'lunch',
        startTime: minutesToTime(lunchStart),
        endTime: minutesToTime(lunchEnd),
        durationMinutes: lunch.durationMinutes,
      });
      cursor = lunchEnd;
      lunchPlaced = true;
    }
  };

  maybePlaceLunch();

  for (let i = 0; i < remainingVisits.length; i += 1) {
    const item = remainingVisits[i];
    const venue = item.venue;
    const visitMinutes = Number(item.visitMinutes ?? venue.defaultVisitMinutes);
    const originVenue = i === 0 ? prevVenue : remainingVisits[i - 1].venue;

    if (originVenue) {
      const mode =
        item.isModeOverridden && item.transitionModeOverride
          ? item.transitionModeOverride
          : defaultTransportMode;
      const tr = getTransition(originVenue.id, venue.id, mode);
      if (tr && tr.available !== false) {
        const tStart = cursor;
        const tEnd = tStart + tr.durationMinutes;
        events.push({
          eventType: 'transition',
          startTime: minutesToTime(tStart),
          endTime: minutesToTime(tEnd),
          venueId: venue.id,
          transportMode: mode,
          isModeOverridden: Boolean(item.isModeOverridden),
          durationMinutes: tr.durationMinutes,
          distanceMeters: tr.distanceMeters,
          source: tr.source,
        });
        cursor = tEnd;
        maybePlaceLunch();
      }
    }

    const dayKey = getDayKeyFromIsoDate(isoDate);
    const dayHours = venue.openingHours?.[dayKey];
    let effectiveOpenMin = dayHours && !dayHours.closed ? timeToMinutes(dayHours.open) : null;
    let effectiveCloseMin = dayHours && !dayHours.closed ? timeToMinutes(dayHours.close) : null;

    if (venue.specialTimeStart) {
      const spOpen = timeToMinutes(venue.specialTimeStart);
      if (spOpen !== null && (effectiveOpenMin === null || spOpen > effectiveOpenMin)) {
        effectiveOpenMin = spOpen;
      }
    }
    if (venue.specialTimeEnd) {
      const spClose = timeToMinutes(venue.specialTimeEnd);
      if (spClose !== null && (effectiveCloseMin === null || spClose < effectiveCloseMin)) {
        effectiveCloseMin = spClose;
      }
    }

    if (effectiveOpenMin !== null && cursor < effectiveOpenMin) {
      events.push({
        eventType: 'wait',
        startTime: minutesToTime(cursor),
        endTime: minutesToTime(effectiveOpenMin),
        venueId: venue.id,
        durationMinutes: effectiveOpenMin - cursor,
      });
      cursor = effectiveOpenMin;
      maybePlaceLunch();
    }

    const vStart = cursor;
    const vEnd = vStart + visitMinutes;
    const vStartStr = minutesToTime(vStart);
    const vEndStr = minutesToTime(vEnd);

    const check = checkVisitConstraints({
      isoDate,
      startTime: vStartStr,
      endTime: vEndStr,
      openingHours: venue.openingHours,
      seasonStart: venue.seasonStart,
      seasonEnd: venue.seasonEnd,
      specialTimeStart: venue.specialTimeStart,
      specialTimeEnd: venue.specialTimeEnd,
    });

    const exceedsDay = vEnd > dayEndMin;
    if (!check.valid || exceedsDay) {
      const limitEnd =
        effectiveCloseMin !== null ? Math.min(effectiveCloseMin, dayEndMin) : dayEndMin;
      const availableWindow = limitEnd - vStart;
      let shortenToMinutes = null;
      if (availableWindow >= BUSINESS_RULES.BR05_MIN_VISIT_MINUTES) {
        const candidate =
          Math.floor(availableWindow / BUSINESS_RULES.BR05_VISIT_STEP_MINUTES) *
          BUSINESS_RULES.BR05_VISIT_STEP_MINUTES;
        if (candidate >= BUSINESS_RULES.BR05_MIN_VISIT_MINUTES && candidate < visitMinutes) {
          shortenToMinutes = candidate;
        }
      }

      const reasons = [...check.issues];
      if (exceedsDay) {
        reasons.push(`Ziyaret günlük zaman aralığının (${minutesToTime(dayEndMin)}) dışına taşıyor.`);
      }

      conflictVisits.push({
        eventId: item.eventId,
        venueId: venue.id,
        venueName: venue.name,
        arrivalTime: vStartStr,
        closeTime: effectiveCloseMin !== null ? minutesToTime(effectiveCloseMin) : null,
        visitMinutes,
        shortenToMinutes,
        reasons,
      });
    }

    events.push({
      eventType: 'visit',
      eventId: item.eventId,
      startTime: vStartStr,
      endTime: vEndStr,
      venueId: venue.id,
      venueName: venue.name,
      visitMinutes,
      visitStatus: item.visitStatus || 'pending',
      mayMiss: Boolean(item.mayMiss),
    });

    cursor = vEnd;
    maybePlaceLunch();
  }

  return {
    events,
    conflictVisits,
    lunchRemoved,
    endCursor: cursor,
  };
}
