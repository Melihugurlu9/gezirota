import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BUSINESS_RULES, SYSTEM_LIMITS, CITIES, VENUE_CATEGORIES } from '../src/businessRules.js';
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatTime,
  formatDurationMinutes,
} from '../src/locale.js';
import {
  roundCurrency,
  roundOccupancy,
  roundRating,
  ceilMinutesFromMs,
  ceilMinutesFromSeconds,
} from '../src/rounding.js';
import {
  validateFullName,
  validateEmail,
  validatePassword,
  validateRegistrationInput,
  validatePasswordChangeInput,
  isSafeReturnPath,
} from '../src/validation.js';
import {
  ACCESS_ROLES,
  PERMISSIONS,
  PERMISSION_MATRIX,
  hasPermission,
  resolveAccessRole,
} from '../src/permissions.js';

describe('Merkezi İş Kuralları Yapılandırması (C7 / NFR-17)', () => {
  it('BR-01 – BR-20 sayısal sınırlarını SRS v1.1 ile uyumlu şekilde barındırır', () => {
    assert.equal(CITIES.length, 5);
    assert.equal(VENUE_CATEGORIES.length, 7);

    // BR-01
    assert.equal(BUSINESS_RULES.BR01_MIN_TRIP_DAYS, 1);
    assert.equal(BUSINESS_RULES.BR01_MAX_TRIP_DAYS, 7);
    assert.equal(BUSINESS_RULES.BR01_MAX_FUTURE_START_DAYS, 180);

    // BR-02
    assert.equal(BUSINESS_RULES.BR02_STEP_MINUTES, 15);
    assert.equal(BUSINESS_RULES.BR02_LATEST_END_TIME, '23:45');
    assert.equal(BUSINESS_RULES.BR02_MIN_DURATION_HOURS, 4);
    assert.equal(BUSINESS_RULES.BR02_MAX_DURATION_HOURS, 14);

    // BR-04, BR-05
    assert.equal(BUSINESS_RULES.BR04_MAX_VISITS_PER_DAY, 8);
    assert.equal(BUSINESS_RULES.BR04_MOVE_TO_TOMORROW_MAX_EXISTING_VISITS, 7);
    assert.equal(BUSINESS_RULES.BR05_MIN_VISIT_MINUTES, 15);
    assert.equal(BUSINESS_RULES.BR05_MAX_VISIT_MINUTES, 480);

    // BR-08, BR-09, BR-10
    assert.equal(BUSINESS_RULES.BR08_LONG_WALK_THRESHOLD_MINUTES, 30);
    assert.equal(BUSINESS_RULES.BR09_CAR_PARKING_BUFFER_MINUTES, 10);
    assert.equal(BUSINESS_RULES.BR10_DEFAULTS.transit.speedKmh, 15.0);
    assert.equal(BUSINESS_RULES.BR10_DEFAULTS.transit.fixedMinutes, 10);
    assert.equal(BUSINESS_RULES.BR10_ADMIN_RANGES.driving.minFixedMinutes, 10);
    assert.equal(BUSINESS_RULES.BR10_ADMIN_RANGES.driving.maxFixedMinutes, 10);

    // BR-11, BR-12, BR-13, BR-14, BR-15
    assert.equal(BUSINESS_RULES.BR11_DEFAULT_DURATION_MINUTES, 60);
    assert.equal(BUSINESS_RULES.BR12_DISCOUNT_RATES['0-6'], 1.0);
    assert.equal(BUSINESS_RULES.BR12_DISCOUNT_RATES['7-17'], 0.5);
    assert.equal(BUSINESS_RULES.BR12_DISCOUNT_RATES['18-64'], 0.0);
    assert.equal(BUSINESS_RULES.BR12_DISCOUNT_RATES['65+'], 0.5);
    assert.equal(BUSINESS_RULES.BR12_DISCOUNT_RATES.student, 0.5);
    assert.equal(BUSINESS_RULES.BR13_MAX_PEOPLE, 6);
    assert.equal(BUSINESS_RULES.BR13_MAX_BUDGET_TL, 100000);
    assert.equal(BUSINESS_RULES.BR14_REPLAN_DELAY_THRESHOLD_MINUTES, 15);
    assert.equal(BUSINESS_RULES.BR15_MAX_RATING, 5);

    // BR-17, BR-18, BR-19, BR-20
    assert.equal(BUSINESS_RULES.BR17_REAPPLY_COOLDOWN_HOURS, 24);
    assert.equal(BUSINESS_RULES.BR18_LOCATION_UPDATE_INTERVAL_SECONDS, 60);
    assert.equal(BUSINESS_RULES.BR19_MAX_ACTIVE_OWNED_TRIPS, 10);
    assert.equal(BUSINESS_RULES.BR20_MAX_FAILED_LOGIN_ATTEMPTS, 5);
    assert.equal(BUSINESS_RULES.BR20_LOCKOUT_DURATION_MINUTES, 15);

    // M1 sistem sınırları
    assert.equal(SYSTEM_LIMITS.SESSION_IDLE_TIMEOUT_HOURS, 24);
    assert.equal(SYSTEM_LIMITS.NOTIFICATION_RETENTION_DAYS, 30);
    assert.equal(SYSTEM_LIMITS.BCRYPT_MIN_ROUNDS, 10);
    assert.equal(SYSTEM_LIMITS.TIMEZONE, 'Europe/Istanbul');
  });
});

describe('Yerelleştirme ve Yuvarlama (NFR-16, RR-10)', () => {
  it('Europe/Istanbul saat diliminde GG.AA.YYYY ve 24 saatlik SS:DD üretir', () => {
    // 2026-12-12T21:05:00Z -> Europe/Istanbul (+03:00) = 13.12.2026 00:05
    const sample = new Date('2026-12-12T21:05:00.000Z');
    assert.equal(formatDate(sample), '13.12.2026');
    assert.equal(formatTime(sample), '00:05');
    assert.equal(formatDateTime(sample), '13.12.2026 00:05');
  });

  it('Para tutarlarını 1.640,00 TL biçiminde ve yarım kuruş yukarı yuvarlayarak formatlar', () => {
    assert.equal(formatCurrency(1640), '1.640,00 TL');
    assert.equal(formatCurrency(0), '0,00 TL');
    assert.equal(formatCurrency(150.5), '150,50 TL');
    assert.equal(formatCurrency(1234567.895), '1.234.567,90 TL');
    assert.equal(roundCurrency(10.005), 10.01);
  });

  it('Doluluk, puan ve süre yuvarlamalarını RR-10 / FR-25 kurallarına göre yapar', () => {
    assert.equal(roundOccupancy(61.5), 62);
    assert.equal(roundOccupancy(61.4), 61);
    assert.equal(roundRating(4.25), 4.3);
    assert.equal(roundRating(4.24), 4.2);
    assert.equal(ceilMinutesFromSeconds(721), 13);
    assert.equal(ceilMinutesFromMs(1), 1);
    assert.equal(ceilMinutesFromMs(5 * 60 * 1000), 5);
    assert.equal(formatDurationMinutes(90), '1 sa 30 dk');
  });
});

describe('FR-01 ve FR-05 Girdi Doğrulama', () => {
  it('Geçerli Türkçe Ad Soyad, e-posta ve şifreyi kabul eder (AC-01.1)', () => {
    const res = validateRegistrationInput({
      fullName: "Ayşe O'Connor-Yılmaz",
      email: 'Ayse@Test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });
    assert.equal(res.valid, true);
    assert.equal(res.sanitized.email, 'ayse@test.com');
  });

  it('Kural dışı şifreleri reddeder (AC-01.3: gezigezi, Gezi12)', () => {
    assert.ok(validatePassword('gezigezi'));
    assert.ok(validatePassword('Gezi12'));
    assert.ok(validatePassword('12345678'));
    assert.ok(validatePassword('a'.repeat(64) + '1'));
    assert.equal(validatePassword('Gezi2026'), null);
    assert.equal(validatePassword('Rota2027'), null);
  });

  it('Kural dışı Ad Soyad ve e-postaları reddeder', () => {
    assert.ok(validateFullName('A'));
    assert.ok(validateFullName('A'.repeat(51)));
    assert.ok(validateFullName('Ayşe 123'));
    assert.ok(validateFullName('<script>alert(1)</script>'));
    assert.ok(validateEmail('gecersiz'));
    assert.ok(validateEmail(`${'a'.repeat(92)}@test.com`));
  });

  it('Mevcut şifre ile aynı yeni şifreyi reddeder (AC-01.8)', () => {
    const res = validatePasswordChangeInput({
      currentPassword: 'Gezi2026',
      newPassword: 'Gezi2026',
      newPasswordConfirm: 'Gezi2026',
    });
    assert.equal(res.valid, false);
    assert.ok(res.fieldErrors.newPassword);
  });

  it('Açık yönlendirme (open redirect) yollarını engeller', () => {
    assert.equal(isSafeReturnPath('/paylas/abc123'), true);
    assert.equal(isSafeReturnPath('https://evil.example'), false);
    assert.equal(isSafeReturnPath('//evil.example'), false);
  });
});

describe('Bölüm 2.3 Yetki Matrisi (FR-04 / NFR-05)', () => {
  it('Yönetici gezi işlemlerine erişemez, yalnızca mekan/ulaşım/yorum yönetimine erişir', () => {
    const adminRole = resolveAccessRole({ role: 'admin' });
    assert.equal(adminRole, ACCESS_ROLES.ADMIN);
    assert.equal(hasPermission(adminRole, PERMISSIONS.VIEW_VENUES_AND_REVIEWS), true);
    assert.equal(hasPermission(adminRole, PERMISSIONS.ADMIN_MANAGE_VENUES), true);
    assert.equal(hasPermission(adminRole, PERMISSIONS.ADMIN_MANAGE_TRANSPORT), true);
    assert.equal(hasPermission(adminRole, PERMISSIONS.ADMIN_MODERATE_REVIEWS), true);
    assert.equal(hasPermission(adminRole, PERMISSIONS.CREATE_TRIP), false);
    assert.equal(hasPermission(adminRole, PERMISSIONS.VIEW_FULL_TRIP_PLAN), false);
    assert.equal(hasPermission(adminRole, PERMISSIONS.USE_GROUP_CHAT), false);
    assert.equal(hasPermission(adminRole, PERMISSIONS.SHARE_AND_VIEW_LOCATIONS), false);
  });

  it('Gezi Sahibi, Gezi Üyesi ve ilgisiz Gezgin yetkilerini doğru ayırır', () => {
    assert.equal(hasPermission(ACCESS_ROLES.TRIP_OWNER, PERMISSIONS.MANAGE_TRIP_AND_PLAN), true);
    assert.equal(hasPermission(ACCESS_ROLES.TRIP_MEMBER, PERMISSIONS.MANAGE_TRIP_AND_PLAN), false);
    assert.equal(hasPermission(ACCESS_ROLES.TRIP_MEMBER, PERMISSIONS.LEAVE_TRIP), true);
    assert.equal(hasPermission(ACCESS_ROLES.TRIP_OWNER, PERMISSIONS.LEAVE_TRIP), false);
    assert.equal(hasPermission(ACCESS_ROLES.TRIP_MEMBER, PERMISSIONS.SUGGEST_VENUE_TO_PLAN), true);
    assert.equal(
      hasPermission(ACCESS_ROLES.TRAVELER_UNRELATED, PERMISSIONS.VIEW_FULL_TRIP_PLAN),
      false,
    );
    assert.equal(
      hasPermission(ACCESS_ROLES.TRAVELER_UNRELATED, PERMISSIONS.ADMIN_MANAGE_VENUES),
      false,
    );
    assert.equal(Object.keys(PERMISSION_MATRIX).length, 20);
  });
});
