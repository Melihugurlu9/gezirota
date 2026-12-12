/**
 * M3 Gezi Oluşturma ve Düzenleme Girdi Doğrulaması (FR-12, BR-01, BR-02, BR-13)
 */

import {
  AGE_GROUPS,
  BUSINESS_RULES,
  CITIES,
  SYSTEM_LIMITS,
  TRANSPORT_MODES,
} from './businessRules.js';
import { timeToMinutes } from './venueValidation.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function parseIsoDateUtc(isoDate) {
  if (typeof isoDate !== 'string' || !ISO_DATE_REGEX.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export function formatUtcDateToIso(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToIsoDate(isoDate, days) {
  const dt = parseIsoDateUtc(isoDate);
  if (!dt) return null;
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcDateToIso(dt);
}

/**
 * İki YYYY-MM-DD tarihi arasındaki gün farkını (end - start) döndürür.
 */
export function diffIsoDays(startIso, endIso) {
  const s = parseIsoDateUtc(startIso);
  const e = parseIsoDateUtc(endIso);
  if (!s || !e) return null;
  return Math.round((e.getTime() - s.getTime()) / (24 * 60 * 60 * 1000));
}

export function listIsoDates(startIso, endIso) {
  const diff = diffIsoDays(startIso, endIso);
  if (diff === null || diff < 0) return [];
  const dates = [];
  for (let i = 0; i <= diff; i += 1) {
    dates.push(addDaysToIsoDate(startIso, i));
  }
  return dates;
}

/**
 * BR-02: Günlük zaman aralığı doğrulaması (15 dk adımlar, bitiş <= 23:45, aralık 4–14 saat).
 */
export function validateDayTimeWindow(startTime, endTime) {
  const startMin = timeToMinutes(startTime);
  const endMin = timeToMinutes(endTime);
  if (startMin === null || endMin === null) {
    return 'Başlangıç ve bitiş saatleri SS:DD biçiminde olmalıdır.';
  }
  if (
    startMin % BUSINESS_RULES.BR02_STEP_MINUTES !== 0 ||
    endMin % BUSINESS_RULES.BR02_STEP_MINUTES !== 0
  ) {
    return 'Saatler 15 dakikalık adımlarla seçilmelidir.';
  }
  if (endMin > BUSINESS_RULES.BR02_LATEST_END_MINUTES) {
    return 'Günlük bitiş saati en geç 23:45 olabilir.';
  }
  const length = endMin - startMin;
  if (
    length < BUSINESS_RULES.BR02_MIN_DURATION_MINUTES ||
    length > BUSINESS_RULES.BR02_MAX_DURATION_MINUTES
  ) {
    return 'Günlük zaman aralığı 4 ile 14 saat arasında olmalıdır.';
  }
  return null;
}

/**
 * FR-12: Gezi oluşturma ve Taslak düzenleme doğrulaması.
 */
export function validateTripInput(
  input = {},
  { todayIso, isUpdate = false, transitEnabled = true, existingMembersCount = 0 } = {},
) {
  const fieldErrors = {};

  // Gezi adı: 3–60 karakter
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (
    name.length < SYSTEM_LIMITS.TRIP_NAME_MIN_LENGTH ||
    name.length > SYSTEM_LIMITS.TRIP_NAME_MAX_LENGTH
  ) {
    fieldErrors.name = 'Gezi adı 3–60 karakter arasında olmalıdır.';
  }

  // Şehir: 5 şehirden biri (düzenlemede değiştirilemez)
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  if (!isUpdate && !CITIES.includes(city)) {
    fieldErrors.city = 'Geçerli bir şehir seçin.';
  } else if (isUpdate && input.city !== undefined && !CITIES.includes(city)) {
    fieldErrors.city = 'Geçerli bir şehir seçin.';
  }

  // BR-01: Başlangıç ve bitiş tarihi
  const startDate = typeof input.startDate === 'string' ? input.startDate.slice(0, 10) : '';
  const endDate = typeof input.endDate === 'string' ? input.endDate.slice(0, 10) : '';
  const startDt = parseIsoDateUtc(startDate);
  const endDt = parseIsoDateUtc(endDate);

  if (!startDt) {
    fieldErrors.startDate = 'Geçerli bir başlangıç tarihi seçin.';
  }
  if (!endDt) {
    fieldErrors.endDate = 'Geçerli bir bitiş tarihi seçin.';
  }

  let dayCount = 0;
  if (startDt && endDt) {
    if (todayIso) {
      const daysFromToday = diffIsoDays(todayIso, startDate);
      if (daysFromToday < 0) {
        fieldErrors.startDate = 'Başlangıç tarihi bugünden önce olamaz.';
      } else if (daysFromToday > BUSINESS_RULES.BR01_MAX_FUTURE_START_DAYS) {
        fieldErrors.startDate = `Başlangıç tarihi bugünden en fazla ${BUSINESS_RULES.BR01_MAX_FUTURE_START_DAYS} gün sonra olabilir.`;
      }
    }

    const diff = diffIsoDays(startDate, endDate);
    if (diff < 0) {
      fieldErrors.endDate = 'Bitiş tarihi başlangıç tarihinden önce olamaz.';
    } else {
      dayCount = diff + 1;
      if (
        dayCount < BUSINESS_RULES.BR01_MIN_TRIP_DAYS ||
        dayCount > BUSINESS_RULES.BR01_MAX_TRIP_DAYS
      ) {
        fieldErrors.endDate = `Gezi süresi ${BUSINESS_RULES.BR01_MIN_TRIP_DAYS}–${BUSINESS_RULES.BR01_MAX_TRIP_DAYS} gün arasında olmalıdır.`;
      }
    }
  }

  // BR-02: Günlük zaman aralığı
  const dailyStartTime = input.dailyStartTime || BUSINESS_RULES.BR02_DEFAULT_START_TIME;
  const dailyEndTime = input.dailyEndTime || BUSINESS_RULES.BR02_DEFAULT_END_TIME;
  const windowErr = validateDayTimeWindow(dailyStartTime, dailyEndTime);
  if (windowErr) {
    fieldErrors.dailyTimeWindow = windowErr;
  }

  // Ulaşım türü
  const transportMode = input.transportMode || TRANSPORT_MODES.WALKING;
  const validModes = Object.values(TRANSPORT_MODES);
  if (!validModes.includes(transportMode)) {
    fieldErrors.transportMode = 'Geçerli bir ulaşım türü seçin.';
  } else if (transportMode === TRANSPORT_MODES.TRANSIT && !transitEnabled) {
    fieldErrors.transportMode = 'Toplu taşıma seçeneği şu an devre dışıdır.';
  }

  // Gezi sahibinin bilgileri
  const ownerAgeGroup = input.ownerAgeGroup || '18-64';
  if (!AGE_GROUPS.includes(ownerAgeGroup)) {
    fieldErrors.ownerAgeGroup = 'Geçerli bir yaş grubu seçin.';
  }
  const ownerIsStudent = Boolean(input.ownerIsStudent);

  // Hesapsız kişiler (isteğe bağlı) & BR-13 kişi sınırı
  const rawGuests = Array.isArray(input.guests) ? input.guests : [];
  const sanitizedGuests = [];
  for (let i = 0; i < rawGuests.length; i += 1) {
    const g = rawGuests[i] || {};
    const label = typeof g.label === 'string' ? g.label.trim() : '';
    const ageGroup = g.ageGroup || '18-64';
    if (
      label.length < SYSTEM_LIMITS.GUEST_LABEL_MIN_LENGTH ||
      label.length > SYSTEM_LIMITS.GUEST_LABEL_MAX_LENGTH
    ) {
      fieldErrors.guests = 'Her hesapsız kişi için 1–30 karakterlik bir etiket girin.';
      break;
    }
    if (!AGE_GROUPS.includes(ageGroup)) {
      fieldErrors.guests = 'Hesapsız kişi için geçerli bir yaş grubu seçin.';
      break;
    }
    sanitizedGuests.push({
      label,
      ageGroup,
      isStudent: Boolean(g.isStudent),
    });
  }

  const totalPeople = 1 + sanitizedGuests.length + existingMembersCount;
  if (totalPeople > BUSINESS_RULES.BR13_MAX_PEOPLE) {
    fieldErrors.guests = `Gezi kişi sayısı en fazla ${BUSINESS_RULES.BR13_MAX_PEOPLE} olabilir.`;
  }

  // Bütçe: isteğe bağlı 0–100.000 TL (BR-13)
  let budgetTl = null;
  if (input.budgetTl !== null && input.budgetTl !== undefined && input.budgetTl !== '') {
    const parsedBudget = Number(input.budgetTl);
    const twoDecimals =
      Number.isFinite(parsedBudget) &&
      Math.abs(Math.round(parsedBudget * 100) - parsedBudget * 100) < 1e-6;
    if (
      !Number.isFinite(parsedBudget) ||
      parsedBudget < BUSINESS_RULES.BR13_MIN_BUDGET_TL ||
      parsedBudget > BUSINESS_RULES.BR13_MAX_BUDGET_TL ||
      !twoDecimals
    ) {
      fieldErrors.budgetTl = 'Bütçe 0–100.000 TL arasında ve en fazla 2 ondalıklı olmalıdır.';
    } else {
      budgetTl = Math.round(parsedBudget * 100) / 100;
    }
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      name,
      city,
      startDate,
      endDate,
      dayCount,
      dailyStartTime,
      dailyEndTime,
      transportMode,
      ownerAgeGroup,
      ownerIsStudent,
      guests: sanitizedGuests,
      budgetTl,
    },
  };
}
