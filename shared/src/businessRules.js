/**
 * GeziRota Merkezi İş Kuralları ve Yapılandırma Modülü (C7 / NFR-17)
 * SRS v1.1 & Requirements Review v1.1 (BR-01 – BR-20 ve ilgili sistem sınırları)
 *
 * Tüm sayısal sınırlar tek kaynak olarak burada tanımlanır.
 */

export const CITIES = Object.freeze([
  'İstanbul',
  'Antalya',
  'Nevşehir (Kapadokya)',
  'İzmir',
  'Muğla',
]);

export const VENUE_CATEGORIES = Object.freeze([
  'Müze',
  'Tarihi yer',
  'Doğa',
  'Plaj ve koy',
  'Yeme-içme',
  'Alışveriş',
  'Deneyim',
]);

export const TRANSPORT_MODES = Object.freeze({
  WALKING: 'walking',
  DRIVING: 'driving',
  CYCLING: 'cycling',
  TRANSIT: 'transit',
});

export const AGE_GROUPS = Object.freeze(['0-6', '7-17', '18-64', '65+']);

export const USER_ROLES = Object.freeze({
  TRAVELER: 'traveler', // Gezgin
  ADMIN: 'admin',       // Yönetici
});

export const TRIP_STATUSES = Object.freeze({
  DRAFT: 'draft',             // Taslak
  PLANNED: 'planned',         // Planlandı
  IN_PROGRESS: 'in_progress', // Devam Ediyor
  COMPLETED: 'completed',     // Tamamlandı
  CANCELLED: 'cancelled',     // İptal Edildi
});

export const TRIP_VISIBILITIES = Object.freeze({
  PRIVATE: 'private', // Özel
  LINK: 'link',       // Bağlantıyla paylaşılan
  PUBLIC: 'public',   // Herkese açık
});

export const JOIN_REQUEST_STATUSES = Object.freeze({
  PENDING: 'pending',     // Beklemede
  ACCEPTED: 'accepted',   // Kabul Edildi
  REJECTED: 'rejected',   // Reddedildi
  WITHDRAWN: 'withdrawn', // Geri Çekildi
  EXPIRED: 'expired',     // Süresi Doldu
});

export const BUSINESS_RULES = Object.freeze({
  // BR-01: Gezi tarihleri
  BR01_MIN_TRIP_DAYS: 1,
  BR01_MAX_TRIP_DAYS: 7,
  BR01_MAX_FUTURE_START_DAYS: 180,

  // BR-02: Günlük zaman aralığı
  BR02_STEP_MINUTES: 15,
  BR02_LATEST_END_TIME: '23:45',
  BR02_LATEST_END_MINUTES: 23 * 60 + 45, // 1425 dk
  BR02_MIN_DURATION_HOURS: 4,
  BR02_MAX_DURATION_HOURS: 14,
  BR02_MIN_DURATION_MINUTES: 4 * 60,     // 240 dk
  BR02_MAX_DURATION_MINUTES: 14 * 60,    // 840 dk
  BR02_DEFAULT_START_TIME: '09:00',
  BR02_DEFAULT_END_TIME: '20:00',

  // BR-03: Gün kapasitesi (son etkinlik bitişi <= günlük aralık bitişi)
  BR03_OVERFLOW_TOLERANCE_MINUTES: 0,

  // BR-04: Günlük ziyaret sınırı
  BR04_MAX_VISITS_PER_DAY: 8,
  BR04_MAX_TRIP_LIST_MULTIPLIER: 8, // gün sayısı × 8
  BR04_MOVE_TO_TOMORROW_MAX_EXISTING_VISITS: 7, // RR-21 / FR-33

  // BR-05: Ziyaret süresi
  BR05_MIN_VISIT_MINUTES: 15,
  BR05_MAX_VISIT_MINUTES: 480, // 8 saat
  BR05_VISIT_STEP_MINUTES: 15,

  // BR-06: Açılış saatleri
  BR06_MIN_OPEN_DAYS_PER_WEEK: 1,
  BR06_FULL_DAY_OPEN: '00:00',
  BR06_FULL_DAY_CLOSE: '23:59',

  // BR-07: Mevsim ve özel saat
  BR07_DEFAULT_BEACH_SEASON_START: '01.05', // GG.AA
  BR07_DEFAULT_BEACH_SEASON_END: '31.10',   // GG.AA

  // BR-08: Uzun yürüyüş önerisi
  BR08_LONG_WALK_THRESHOLD_MINUTES: 30, // > 30 dk (31 dk ve üzeri öneri)

  // BR-09: Park payı
  BR09_CAR_PARKING_BUFFER_MINUTES: 10, // Sabit 10 dk (RR-24)

  // BR-10: Ortalama değer hız ve sabit payları (FR-29 aralıkları dahil)
  BR10_DISTANCE_FALLBACK_PRIORITY: Object.freeze(['driving', 'walking', 'cycling']),
  BR10_DEFAULTS: Object.freeze({
    walking: Object.freeze({ speedKmh: 4.5, fixedMinutes: 0 }),
    cycling: Object.freeze({ speedKmh: 14.0, fixedMinutes: 0 }),
    driving: Object.freeze({ speedKmh: 25.0, fixedMinutes: 10 }), // BR-09 park payı dahil
    transit: Object.freeze({ speedKmh: 15.0, fixedMinutes: 10 }), // RR-15
  }),
  BR10_ADMIN_RANGES: Object.freeze({
    walking: Object.freeze({ minSpeedKmh: 2.0, maxSpeedKmh: 7.0, minFixedMinutes: 0, maxFixedMinutes: 30 }),
    cycling: Object.freeze({ minSpeedKmh: 8.0, maxSpeedKmh: 25.0, minFixedMinutes: 0, maxFixedMinutes: 30 }),
    driving: Object.freeze({ minSpeedKmh: 10.0, maxSpeedKmh: 60.0, minFixedMinutes: 10, maxFixedMinutes: 10 }),
    transit: Object.freeze({ minSpeedKmh: 8.0, maxSpeedKmh: 40.0, minFixedMinutes: 0, maxFixedMinutes: 30 }),
  }),

  // BR-11: Öğle molası
  BR11_MIN_DAY_LENGTH_FOR_LUNCH_MINUTES: 6 * 60, // > 6 saat (6 sa 15 dk ve üzeri)
  BR11_WINDOW_START: '12:00',
  BR11_WINDOW_END: '14:00',
  BR11_WINDOW_START_MINUTES: 12 * 60, // 720 dk
  BR11_WINDOW_END_MINUTES: 14 * 60,   // 840 dk
  BR11_DEFAULT_DURATION_MINUTES: 60,
  BR11_MIN_DURATION_MINUTES: 30,
  BR11_MAX_DURATION_MINUTES: 90,
  BR11_STEP_MINUTES: 15,

  // BR-12: Bilet indirim oranları (en yüksek uygulanır, birleşmez)
  BR12_DISCOUNT_RATES: Object.freeze({
    '0-6': 1.0,
    '7-17': 0.5,
    '18-64': 0.0,
    '65+': 0.5,
    student: 0.5,
  }),

  // BR-13: Kişi sayısı ve bütçe
  BR13_MIN_PEOPLE: 1,
  BR13_MAX_PEOPLE: 6,
  BR13_MIN_BUDGET_TL: 0,
  BR13_MAX_BUDGET_TL: 100000,

  // BR-14: Gecikme / erken bitiş eşiği
  BR14_REPLAN_DELAY_THRESHOLD_MINUTES: 15,
  BR14_EARLY_FINISH_THRESHOLD_MINUTES: 15,

  // BR-15: Tamamlama ve yorum
  BR15_MIN_RATING: 1,
  BR15_MAX_RATING: 5,
  BR15_MIN_REVIEW_LENGTH: 10,
  BR15_MAX_REVIEW_LENGTH: 500,
  BR15_MAX_REVIEWS_PER_USER_PER_VENUE: 1,

  // BR-16: Gezi yetkileri ve paylaşım
  BR16_SHARE_CODE_MIN_LENGTH: 22, // FR-36

  // BR-17: Katılma isteği
  BR17_MAX_PENDING_REQUESTS_PER_USER_PER_TRIP: 1,
  BR17_REAPPLY_COOLDOWN_HOURS: 24,
  BR17_REAPPLY_COOLDOWN_MS: 24 * 60 * 60 * 1000,
  BR17_NOTE_MAX_LENGTH: 200,
  BR17_REJECTION_REASON_MAX_LENGTH: 200,

  // BR-18: Konum paylaşımı
  BR18_LOCATION_UPDATE_INTERVAL_SECONDS: 60,
  BR18_LOCATION_STALE_DIM_MINUTES: 5,
  BR18_LOCATION_HIDE_MINUTES: 30,
  BR18_LOCATION_DELETE_MAX_MINUTES: 5, // RR-17 / NFR-08

  // BR-19: Aktif gezi sınırı ve takip kuralları
  BR19_MAX_ACTIVE_OWNED_TRIPS: 10,
  BR19_UNDO_CHECKIN_MAX_MINUTES: 5, // FR-31 / RR-18

  // BR-20: Hesap kilidi
  BR20_MAX_FAILED_LOGIN_ATTEMPTS: 5,
  BR20_LOCKOUT_DURATION_MINUTES: 15,
  BR20_LOCKOUT_DURATION_MS: 15 * 60 * 1000,
});

export const SYSTEM_LIMITS = Object.freeze({
  // M1 Kullanıcı ve Hesap (FR-01 – FR-06)
  FULL_NAME_MIN_LENGTH: 2,
  FULL_NAME_MAX_LENGTH: 50,
  EMAIL_MAX_LENGTH: 100,
  PASSWORD_MIN_LENGTH: 8,
  PASSWORD_MAX_LENGTH: 64,
  BCRYPT_MIN_ROUNDS: 10, // NFR-04
  SESSION_IDLE_TIMEOUT_HOURS: 24, // FR-02
  SESSION_IDLE_TIMEOUT_MS: 24 * 60 * 60 * 1000,
  NOTIFICATION_RETENTION_DAYS: 30, // FR-06
  NOTIFICATION_RETENTION_MS: 30 * 24 * 60 * 60 * 1000,
  PLAN_UPDATED_NOTIFICATION_DEDUP_MINUTES: 10, // FR-41 / AC-14.7
  PLAN_UPDATED_NOTIFICATION_DEDUP_MS: 10 * 60 * 1000,

  // M2 Mekan Kataloğu (FR-07 – FR-11)
  VENUE_NAME_MIN_LENGTH: 2,
  VENUE_NAME_MAX_LENGTH: 100,
  VENUE_SEARCH_MIN_LENGTH: 2,
  VENUE_DESCRIPTION_MAX_LENGTH: 1000,
  VENUE_MAX_TICKET_PRICE_TL: 10000,
  VENUE_LAT_MIN: 35.0,
  VENUE_LAT_MAX: 43.0,
  VENUE_LNG_MIN: 25.0,
  VENUE_LNG_MAX: 45.0,
  REVIEWS_PAGE_SIZE: 10,

  // M3 Gezi Planlama (FR-12 – FR-23)
  TRIP_NAME_MIN_LENGTH: 3,
  TRIP_NAME_MAX_LENGTH: 60,
  GUEST_LABEL_MIN_LENGTH: 1,
  GUEST_LABEL_MAX_LENGTH: 30,
  SUGGEST_TIME_BUDGET_RATIO: 0.6, // FR-14 (%60)
  AUTO_TRANSITION_MAX_DELAY_MINUTES: 5, // FR-23

  // M4 Harita ve Ulaşım (FR-24 – FR-29, C4, NFR-14)
  ORS_DIRECTIONS_DAILY_LIMIT: 2000,
  ORS_MATRIX_DAILY_LIMIT: 500,
  ORS_PER_MINUTE_LIMIT: 40,
  EXTERNAL_API_TIMEOUT_MS: 5000, // NFR-14
  MANUAL_REFRESH_COOLDOWN_MINUTES: 10, // FR-29
  REAL_DATA_MIN_RATIO: 0.95, // FR-24 (2993 / 3150)

  // M6–M7 Takip ve Grup (FR-35, FR-43 – FR-45)
  PROXIMITY_ARRIVAL_RADIUS_METERS: 150, // FR-35
  CHAT_MESSAGE_MIN_LENGTH: 1,
  CHAT_MESSAGE_MAX_LENGTH: 500,
  CHAT_INITIAL_PAGE_SIZE: 50,
  MEETING_POINT_NOTE_MAX_LENGTH: 60,
  MAX_PENDING_SUGGESTIONS_PER_MEMBER: 3, // FR-45

  // NFR-11 / NFR-13 / RR-14
  MIN_VIEWPORT_WIDTH_PX: 375,
  DESKTOP_VIEWPORT_WIDTH_PX: 1366,
  MIN_TOUCH_TARGET_PX: 44,
  LOADING_INDICATOR_THRESHOLD_MS: 1000, // RR-14
  TIMEZONE: 'Europe/Istanbul',
  LOCALE: 'tr-TR',
  CURRENCY_SYMBOL: 'TL',
});
