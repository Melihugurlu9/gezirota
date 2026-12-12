/**
 * M2 Mekan Doğrulama, BR-06/BR-07 Saat/Mevsim Kontrolleri ve BR-08/09/10 Ulaşım Hesapları
 * SRS v1.1 & Requirements Review v1.1
 */

import {
  BUSINESS_RULES,
  CITIES,
  SYSTEM_LIMITS,
  TRANSPORT_MODES,
  VENUE_CATEGORIES,
} from './businessRules.js';
import { ceilMinutesFromSeconds } from './rounding.js';

export const DAY_KEYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

export const DAY_LABELS_TR = Object.freeze({
  mon: 'Pazartesi',
  tue: 'Salı',
  wed: 'Çarşamba',
  thu: 'Perşembe',
  fri: 'Cuma',
  sat: 'Cumartesi',
  sun: 'Pazar',
});

export const BR10_AVERAGE_EXPLANATION =
  'Ortalama değer: gerçek ulaşım verisi alınamadığı için gerçek yol mesafesi ve ortalama hızla hesaplandı.';

const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MONTH_REGEX = /^(0[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])$/;
const DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function timeToMinutes(hhmm) {
  if (typeof hhmm !== 'string' || !TIME_HHMM_REGEX.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToTime(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * "GG.AA" biçimindeki mevsim tarihini karşılaştırılabilir (ay * 100 + gün) tam sayıya çevirir.
 */
export function parseSeasonDayMonth(ggaa) {
  if (typeof ggaa !== 'string' || !DAY_MONTH_REGEX.test(ggaa)) return null;
  const [day, month] = ggaa.split('.').map(Number);
  if (day > DAYS_IN_MONTH[month]) return null;
  return month * 100 + day;
}

/**
 * Europe/Istanbul veya YYYY-MM-DD tarihinden haftanın gün anahtarını ('mon'..'sun') döndürür.
 */
export function getDayKeyFromIsoDate(isoDateStr) {
  const [y, m, d] = String(isoDateStr).slice(0, 10).split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const jsDay = utc.getUTCDay(); // 0=Sun..6=Sat
  return jsDay === 0 ? 'sun' : DAY_KEYS[jsDay - 1];
}

/**
 * BR-07: Verilen YYYY-MM-DD tarihinin mekanın mevsim kısıtı içinde olup olmadığını kontrol eder.
 */
export function isDateInSeason(isoDateStr, seasonStart, seasonEnd) {
  if (!seasonStart || !seasonEnd) return true;
  const startVal = parseSeasonDayMonth(seasonStart);
  const endVal = parseSeasonDayMonth(seasonEnd);
  if (startVal === null || endVal === null) return true;
  const [, m, d] = String(isoDateStr).slice(0, 10).split('-').map(Number);
  const currentVal = m * 100 + d;
  return currentVal >= startVal && currentVal <= endVal;
}

/**
 * BR-06 & BR-07: Verilen gün ve saat aralığının mekanın açılış saatleri, mevsimi ve özel saatine uyup uymadığını denetler.
 */
export function checkVisitConstraints({
  isoDate,
  startTime,
  endTime,
  openingHours,
  seasonStart,
  seasonEnd,
  specialTimeStart,
  specialTimeEnd,
}) {
  const issues = [];

  if (!isDateInSeason(isoDate, seasonStart, seasonEnd)) {
    issues.push(`Mevsim kısıtı dışında (${seasonStart}–${seasonEnd}).`);
  }

  const dayKey = getDayKeyFromIsoDate(isoDate);
  const dayHours = openingHours?.[dayKey];
  if (!dayHours || dayHours.closed) {
    issues.push(`Mekan ${DAY_LABELS_TR[dayKey]} günü kapalıdır.`);
  } else {
    const openMin = timeToMinutes(dayHours.open);
    const closeMin = timeToMinutes(dayHours.close);
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    if (startMin !== null && openMin !== null && startMin < openMin) {
      issues.push(`Ziyaret mekanın açılış saatinden (${dayHours.open}) önce başlıyor.`);
    }
    if (endMin !== null && closeMin !== null && endMin > closeMin) {
      issues.push(`Ziyaret mekanın kapanış saatinden (${dayHours.close}) sonra bitiyor.`);
    }
  }

  if (specialTimeStart && specialTimeEnd) {
    const spStart = timeToMinutes(specialTimeStart);
    const spEnd = timeToMinutes(specialTimeEnd);
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    if (
      startMin !== null &&
      endMin !== null &&
      spStart !== null &&
      spEnd !== null &&
      (startMin < spStart || endMin > spEnd)
    ) {
      issues.push(`Ziyaret özel saat aralığı (${specialTimeStart}–${specialTimeEnd}) dışında.`);
    }
  }

  return { valid: issues.length === 0, issues };
}

/**
 * FR-09: Mekan ekleme / düzenleme girdi doğrulaması.
 */
export function validateVenueInput(input = {}, { isUpdate = false } = {}) {
  const fieldErrors = {};

  // Ad: 2–100 karakter
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (
    name.length < SYSTEM_LIMITS.VENUE_NAME_MIN_LENGTH ||
    name.length > SYSTEM_LIMITS.VENUE_NAME_MAX_LENGTH
  ) {
    fieldErrors.name = 'Mekan adı 2–100 karakter arasında olmalıdır.';
  }

  // Şehir: 5 şehirden biri
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  if (!isUpdate && !CITIES.includes(city)) {
    fieldErrors.city = 'Geçerli bir şehir seçin.';
  } else if (isUpdate && input.city !== undefined && !CITIES.includes(city)) {
    fieldErrors.city = 'Geçerli bir şehir seçin.';
  }

  // Kategori
  const category = typeof input.category === 'string' ? input.category.trim() : '';
  if (!VENUE_CATEGORIES.includes(category)) {
    fieldErrors.category = 'Geçerli bir kategori seçin.';
  }

  // Konum: enlem 35.0–43.0, boylam 25.0–45.0
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (
    !Number.isFinite(latitude) ||
    latitude < SYSTEM_LIMITS.VENUE_LAT_MIN ||
    latitude > SYSTEM_LIMITS.VENUE_LAT_MAX
  ) {
    fieldErrors.latitude = 'Enlem 35,0 ile 43,0 arasında olmalıdır.';
  }
  if (
    !Number.isFinite(longitude) ||
    longitude < SYSTEM_LIMITS.VENUE_LNG_MIN ||
    longitude > SYSTEM_LIMITS.VENUE_LNG_MAX
  ) {
    fieldErrors.longitude = 'Boylam 25,0 ile 45,0 arasında olmalıdır.';
  }

  // Varsayılan ziyaret süresi: 15–480 dk, 15'in katı (BR-05)
  const defaultVisitMinutes = Number(input.defaultVisitMinutes);
  if (
    !Number.isInteger(defaultVisitMinutes) ||
    defaultVisitMinutes < BUSINESS_RULES.BR05_MIN_VISIT_MINUTES ||
    defaultVisitMinutes > BUSINESS_RULES.BR05_MAX_VISIT_MINUTES ||
    defaultVisitMinutes % BUSINESS_RULES.BR05_VISIT_STEP_MINUTES !== 0
  ) {
    fieldErrors.defaultVisitMinutes =
      "Varsayılan ziyaret süresi 15–480 dakika arasında ve 15'in katı olmalıdır.";
  }

  // Giriş ücreti: 0–10.000 TL, en fazla 2 ondalık
  const rawPrice = input.ticketPriceTl ?? 0;
  const ticketPriceTl = Number(rawPrice);
  const hasMaxTwoDecimals =
    Number.isFinite(ticketPriceTl) && Math.abs(Math.round(ticketPriceTl * 100) - ticketPriceTl * 100) < 1e-6;
  if (
    !Number.isFinite(ticketPriceTl) ||
    ticketPriceTl < 0 ||
    ticketPriceTl > SYSTEM_LIMITS.VENUE_MAX_TICKET_PRICE_TL ||
    !hasMaxTwoDecimals
  ) {
    fieldErrors.ticketPriceTl =
      'Giriş ücreti 0–10.000 TL arasında ve en fazla 2 ondalıklı olmalıdır.';
  }

  // Açılış saatleri: 7 gün, en az 1 gün açık, açılış < kapanış (BR-06)
  const normalizedHours = {};
  let openDaysCount = 0;
  const rawHours = input.openingHours;
  if (!rawHours || typeof rawHours !== 'object') {
    fieldErrors.openingHours = 'Haftanın 7 günü için açılış saatleri girilmelidir.';
  } else {
    for (const dayKey of DAY_KEYS) {
      const entry = rawHours[dayKey];
      if (!entry || typeof entry !== 'object') {
        fieldErrors.openingHours = `${DAY_LABELS_TR[dayKey]} günü için açılış bilgisi eksik.`;
        break;
      }
      if (entry.closed) {
        normalizedHours[dayKey] = { closed: true, open: null, close: null };
      } else {
        const open = entry.is24Hours ? BUSINESS_RULES.BR06_FULL_DAY_OPEN : entry.open;
        const close = entry.is24Hours ? BUSINESS_RULES.BR06_FULL_DAY_CLOSE : entry.close;
        const openMin = timeToMinutes(open);
        const closeMin = timeToMinutes(close);
        if (openMin === null || closeMin === null || openMin >= closeMin) {
          fieldErrors.openingHours = `${DAY_LABELS_TR[dayKey]} için açılış saati kapanış saatinden önce olmalıdır (SS:DD).`;
          break;
        }
        openDaysCount += 1;
        normalizedHours[dayKey] = { closed: false, open, close };
      }
    }
    if (!fieldErrors.openingHours && openDaysCount < BUSINESS_RULES.BR06_MIN_OPEN_DAYS_PER_WEEK) {
      fieldErrors.openingHours = 'Mekan haftada en az bir gün açık olmalıdır.';
    }
  }

  // Mevsim kısıtı (BR-07): Plaj ve koy için zorunlu, varsayılan 01.05–31.10
  let seasonStart =
    typeof input.seasonStart === 'string' && input.seasonStart.trim() ? input.seasonStart.trim() : null;
  let seasonEnd =
    typeof input.seasonEnd === 'string' && input.seasonEnd.trim() ? input.seasonEnd.trim() : null;

  if (category === 'Plaj ve koy' && !seasonStart && !seasonEnd) {
    seasonStart = BUSINESS_RULES.BR07_DEFAULT_BEACH_SEASON_START;
    seasonEnd = BUSINESS_RULES.BR07_DEFAULT_BEACH_SEASON_END;
  }

  if (seasonStart || seasonEnd) {
    const startNum = parseSeasonDayMonth(seasonStart);
    const endNum = parseSeasonDayMonth(seasonEnd);
    if (startNum === null || endNum === null || startNum > endNum) {
      fieldErrors.season = 'Mevsim kısıtı GG.AA biçiminde ve başlangıç ≤ bitiş olmalıdır.';
    }
  }

  // Özel saat kısıtı (FR-09): başlangıç < bitiş ve aralık >= varsayılan ziyaret süresi
  const specialTimeStart =
    typeof input.specialTimeStart === 'string' && input.specialTimeStart.trim()
      ? input.specialTimeStart.trim()
      : null;
  const specialTimeEnd =
    typeof input.specialTimeEnd === 'string' && input.specialTimeEnd.trim()
      ? input.specialTimeEnd.trim()
      : null;

  if (specialTimeStart || specialTimeEnd) {
    const spStart = timeToMinutes(specialTimeStart);
    const spEnd = timeToMinutes(specialTimeEnd);
    if (spStart === null || spEnd === null || spStart >= spEnd) {
      fieldErrors.specialTime = 'Özel saat kısıtı SS:DD biçiminde ve başlangıç < bitiş olmalıdır.';
    } else if (Number.isInteger(defaultVisitMinutes) && spEnd - spStart < defaultVisitMinutes) {
      fieldErrors.specialTime = 'Özel saat aralığı varsayılan ziyaret süresinden kısa olamaz.';
    }
  }

  // Açıklama: 0–1000 karakter
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length > SYSTEM_LIMITS.VENUE_DESCRIPTION_MAX_LENGTH) {
    fieldErrors.description = 'Açıklama en fazla 1.000 karakter olabilir.';
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      name,
      city,
      category,
      latitude,
      longitude,
      openingHours: normalizedHours,
      defaultVisitMinutes,
      ticketPriceTl: Number.isFinite(ticketPriceTl) ? Math.round(ticketPriceTl * 100) / 100 : 0,
      seasonStart,
      seasonEnd,
      specialTimeStart,
      specialTimeEnd,
      description,
      isPlaceholderData: Boolean(input.isPlaceholderData),
    },
  };
}

/**
 * FR-29.3 & RR-24: Ortalama hız ayarları doğrulaması.
 */
export function validateSpeedSettingInput(mode, { speedKmh, fixedMinutes } = {}) {
  const fieldErrors = {};
  const range = BUSINESS_RULES.BR10_ADMIN_RANGES[mode];
  if (!range) {
    return { valid: false, fieldErrors: { mode: 'Geçersiz ulaşım türü.' } };
  }

  const parsedSpeed = Number(speedKmh);
  if (!Number.isFinite(parsedSpeed) || parsedSpeed < range.minSpeedKmh || parsedSpeed > range.maxSpeedKmh) {
    fieldErrors.speedKmh = `Ortalama hız ${range.minSpeedKmh}–${range.maxSpeedKmh} km/sa aralığında olmalıdır.`;
  }

  const parsedFixed = Number(fixedMinutes);
  if (
    !Number.isInteger(parsedFixed) ||
    parsedFixed < range.minFixedMinutes ||
    parsedFixed > range.maxFixedMinutes
  ) {
    fieldErrors.fixedMinutes =
      mode === TRANSPORT_MODES.DRIVING
        ? 'Araç için park payı 10 dakika olarak sabittir.'
        : `Sabit pay ${range.minFixedMinutes}–${range.maxFixedMinutes} dakika aralığında tam sayı olmalıdır.`;
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      speedKmh: parsedSpeed,
      fixedMinutes: parsedFixed,
    },
  };
}

/**
 * FR-25 & BR-09: Gerçek süre kaydından dakika hesabı (saniye yukarı yuvarlanır; araçla +10 dk park payı).
 */
export function computeRealTravelMinutes(durationSeconds, mode) {
  const baseMinutes = ceilMinutesFromSeconds(durationSeconds);
  const parkingMinutes =
    mode === TRANSPORT_MODES.DRIVING ? BUSINESS_RULES.BR09_CAR_PARKING_BUFFER_MINUTES : 0;
  return {
    baseMinutes,
    parkingMinutes,
    totalMinutes: baseMinutes + parkingMinutes,
  };
}

/**
 * BR-10 & Ek B.2: Ortalama değer formülü:
 * süre (dk) = ceil(yol_mesafesi_km / ortalama_hiz_kmh * 60) + sabit_pay_dk
 * (Kuş uçuşu/doğrusal mesafe KESİNLİKLE kullanılmaz.)
 */
export function computeAverageTravelMinutes(distanceMeters, speedKmh, fixedMinutes) {
  const distanceKm = Number(distanceMeters) / 1000;
  const travelMinutes = Math.ceil((distanceKm / Number(speedKmh)) * 60);
  const fixed = Number(fixedMinutes) || 0;
  return {
    baseMinutes: travelMinutes,
    fixedMinutes: fixed,
    totalMinutes: travelMinutes + fixed,
  };
}

/**
 * BR-08: Yürüyüş geçişi 30 dakikadan uzunsa (31 dk ve üzeri) öneri gösterilir.
 */
export function isLongWalk(walkingMinutes) {
  return Number(walkingMinutes) > BUSINESS_RULES.BR08_LONG_WALK_THRESHOLD_MINUTES;
}
