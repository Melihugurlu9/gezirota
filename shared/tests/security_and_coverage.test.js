import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatDurationMinutes,
  formatTime,
} from '../src/locale.js';
import {
  ceilHoursFromMs,
  ceilMinutesFromMs,
  ceilMinutesFromSeconds,
  roundCurrency,
  roundOccupancy,
} from '../src/rounding.js';
import {
  computeRemainingReplan,
  validateJoinRequestInput,
  validateMeetingPointInput,
  validateReviewInput,
} from '../src/trackingAndSocial.js';
import {
  addDaysToIsoDate,
  listIsoDates,
  parseIsoDateUtc,
  validateDayTimeWindow,
  validateTripInput,
} from '../src/tripValidation.js';
import {
  isSafeReturnPath,
  normalizeEmail,
  normalizeFullName,
  validateEmail,
  validateFullName,
  validateLoginInput,
  validatePassword,
  validatePasswordChangeInput,
  validateRegistrationInput,
} from '../src/validation.js';
import {
  checkVisitConstraints,
  validateSpeedSettingInput,
  validateVenueInput,
} from '../src/venueValidation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function collectSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(js|jsx|mjs|cjs|sql|css)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Faz 5 Güvenlik, Gizli Bilgi Taraması ve NFR-11 Uyumluluk Testleri', () => {
  it('C2 / NFR-07: Kaynak kodda gömülü API anahtarı, özel anahtar veya düz metin seed parolası yoktur ve .env .gitignore içindedir', () => {
    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');
    assert.match(gitignore, /^\.env$/m);

    const files = [
      ...collectSourceFiles(path.join(ROOT_DIR, 'shared/src')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'server/src')),
      ...collectSourceFiles(path.join(ROOT_DIR, 'client/src')),
    ];
    assert.ok(files.length >= 20, 'Kaynak dosyalar taranmalı');

    const forbiddenPatterns = [
      { name: 'ORS/JWT benzeri gömülü anahtar', re: /eyJvcmci[A-Za-z0-9_-]{10,}/ },
      { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{20,}/ },
      { name: 'Stripe live key', re: /sk_live_[0-9A-Za-z]{16,}/ },
      { name: 'Private Key bloğu', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
      { name: 'Düz metin seed parolası', re: /(AdminSeed2026|DemoSeed2026)/ },
    ];

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbiddenPatterns) {
        assert.equal(
          pat.re.test(content),
          false,
          `${pat.name} ihlali bulundu: ${path.relative(ROOT_DIR, filePath)}`,
        );
      }
    }
  });

  it('NFR-11: CSS dosyasında 375px-1366px yatay taşma önlemi ve >= 44x44px dokunmatik hedef kuralları tanımlıdır', () => {
    const css = fs.readFileSync(path.join(ROOT_DIR, 'client/src/styles/global.css'), 'utf8');
    assert.match(css, /overflow-x:\s*hidden/);
    assert.match(css, /min-height:\s*44px/);
    assert.match(css, /min-width:\s*44px/);
    assert.match(css, /input\[type='date'\]/);
    assert.match(css, /input\[type='time'\]/);
    assert.match(css, /@media\s*\(min-width:\s*768px\)/);
  });
});

describe('Faz 5 SC-06 Ortak Modül Dal Kapsamı Testleri', () => {
  it('tripValidation.js tarih, zaman aralığı ve gezi girdi dallarını doğrular', () => {
    assert.equal(parseIsoDateUtc('2026-02-30'), null);
    assert.equal(parseIsoDateUtc('not-a-date'), null);
    assert.equal(addDaysToIsoDate('invalid', 1), null);
    assert.equal(addDaysToIsoDate('2026-12-31', 1), '2027-01-01');
    assert.deepEqual(listIsoDates('2026-12-15', '2026-12-13'), []);
    assert.deepEqual(listIsoDates('2026-12-13', '2026-12-15'), [
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
    ]);

    assert.ok(validateDayTimeWindow('bad', '18:00'));
    assert.ok(validateDayTimeWindow('09:05', '18:00'));
    assert.ok(validateDayTimeWindow('18:00', '23:55'));
    assert.ok(validateDayTimeWindow('09:00', '12:00'));
    assert.ok(validateDayTimeWindow('07:00', '22:00'));
    assert.equal(validateDayTimeWindow('09:00', '19:00'), null);

    const invalidTrip = validateTripInput(
      {
        name: 'AB',
        city: 'Bursa',
        startDate: 'bad',
        endDate: 'bad',
        dailyStartTime: '09:05',
        dailyEndTime: '20:00',
        transportMode: 'transit',
        ownerAgeGroup: 'unknown',
        guests: [{ label: '', ageGroup: '18-64' }],
        budgetTl: 12.345,
      },
      { todayIso: '2026-12-12', transitEnabled: false },
    );
    assert.equal(invalidTrip.valid, false);
    assert.ok(invalidTrip.fieldErrors.name);
    assert.ok(invalidTrip.fieldErrors.city);
    assert.ok(invalidTrip.fieldErrors.startDate);
    assert.ok(invalidTrip.fieldErrors.endDate);
    assert.ok(invalidTrip.fieldErrors.dailyTimeWindow);
    assert.ok(invalidTrip.fieldErrors.transportMode);
    assert.ok(invalidTrip.fieldErrors.ownerAgeGroup);
    assert.ok(invalidTrip.fieldErrors.guests);
    assert.ok(invalidTrip.fieldErrors.budgetTl);

    const badGuestAge = validateTripInput(
      {
        name: 'Geçerli Gezi',
        city: 'İstanbul',
        startDate: '2026-12-20',
        endDate: '2026-12-18',
        transportMode: 'spaceship',
        guests: [{ label: 'Ali', ageGroup: 'invalid' }],
        budgetTl: 100001,
      },
      { todayIso: '2026-12-12', isUpdate: true },
    );
    assert.equal(badGuestAge.valid, false);
    assert.ok(badGuestAge.fieldErrors.endDate);
    assert.ok(badGuestAge.fieldErrors.transportMode);
    assert.ok(badGuestAge.fieldErrors.guests);
    assert.ok(badGuestAge.fieldErrors.budgetTl);
  });

  it('validation.js doğrulama ve açık yönlendirme dallarını kapsar', () => {
    assert.equal(normalizeEmail(123), '');
    assert.equal(normalizeFullName(null), '');
    assert.ok(validateFullName(123));
    assert.ok(validateEmail(null));
    assert.ok(validatePassword(null));

    const regBad = validateRegistrationInput({
      fullName: 'A',
      email: 'bad',
      password: 'abc',
      passwordConfirm: 'xyz',
    });
    assert.equal(regBad.valid, false);
    assert.ok(regBad.fieldErrors.fullName);
    assert.ok(regBad.fieldErrors.email);
    assert.ok(regBad.fieldErrors.password);
    assert.ok(regBad.fieldErrors.passwordConfirm);

    const loginBad = validateLoginInput({ email: '', password: '' });
    assert.equal(loginBad.valid, false);
    assert.ok(loginBad.fieldErrors.email);
    assert.ok(loginBad.fieldErrors.password);

    const pwBad = validatePasswordChangeInput({
      currentPassword: '',
      newPassword: 'short',
      newPasswordConfirm: 'mismatch',
    });
    assert.equal(pwBad.valid, false);
    assert.ok(pwBad.fieldErrors.currentPassword);
    assert.ok(pwBad.fieldErrors.newPassword);
    assert.ok(pwBad.fieldErrors.newPasswordConfirm);

    assert.equal(isSafeReturnPath('/gezilerim'), true);
    assert.equal(isSafeReturnPath('//evil.com'), false);
    assert.equal(isSafeReturnPath('/\\evil'), false);
    assert.equal(isSafeReturnPath('https://evil.com'), false);
    assert.equal(isSafeReturnPath(null), false);
  });

  it('venueValidation.js, locale.js, rounding.js ve trackingAndSocial.js dallarını kapsar', () => {
    const badVenue = validateVenueInput({
      name: 'X',
      city: 'Ankara',
      category: 'Bilinmeyen',
      latitude: 10,
      longitude: 10,
      defaultVisitMinutes: 25,
      ticketPriceTl: -5,
      openingHours: null,
      specialTimeStart: '12:00',
      specialTimeEnd: '10:00',
    });
    assert.equal(badVenue.valid, false);
    assert.ok(badVenue.fieldErrors.name);
    assert.ok(badVenue.fieldErrors.city);
    assert.ok(badVenue.fieldErrors.category);
    assert.ok(badVenue.fieldErrors.latitude);
    assert.ok(badVenue.fieldErrors.longitude);
    assert.ok(badVenue.fieldErrors.defaultVisitMinutes);
    assert.ok(badVenue.fieldErrors.ticketPriceTl);
    assert.ok(badVenue.fieldErrors.openingHours);
    assert.ok(badVenue.fieldErrors.specialTime);

    assert.equal(validateSpeedSettingInput('invalid', {}).valid, false);
    assert.equal(validateSpeedSettingInput('driving', { speedKmh: 200, fixedMinutes: 5 }).valid, false);

    const closedCheck = checkVisitConstraints({
      isoDate: '2026-12-13',
      startTime: '08:00',
      endTime: '20:00',
      openingHours: {
        sun: { closed: true, open: null, close: null },
      },
      seasonStart: '01.05',
      seasonEnd: '31.10',
      specialTimeStart: '10:00',
      specialTimeEnd: '12:00',
    });
    assert.equal(closedCheck.valid, false);
    assert.equal(closedCheck.issues.length, 3);

    const dt = '2026-07-15T14:05:00+03:00';
    assert.equal(formatDate(dt), '15.07.2026');
    assert.equal(formatTime(dt), '14:05');
    assert.equal(formatDateTime(dt), '15.07.2026 14:05');
    assert.equal(formatCurrency(-1234.555), '-1.234,56 TL');
    assert.equal(formatDurationMinutes(45), '45 dk');
    assert.equal(formatDurationMinutes(120), '2 sa');
    assert.equal(formatDurationMinutes(90), '1 sa 30 dk');
    assert.throws(() => formatDate('not-a-date'), RangeError);
    assert.equal(roundCurrency(10.005), 10.01);
    assert.equal(roundOccupancy(62.5), 63);
    assert.equal(ceilMinutesFromMs(-1), 0);
    assert.equal(ceilHoursFromMs(0), 0);
    assert.equal(ceilMinutesFromSeconds(0), 0);

    assert.equal(validateReviewInput({ rating: 3, comment: 'a'.repeat(5) }).valid, false);
    assert.equal(validateJoinRequestInput({ ageGroup: '18-64', isStudent: false, note: 'a'.repeat(250) }).valid, false);
    assert.equal(validateMeetingPointInput({ latitude: 41, longitude: 'NaN', meetingTime: '12:00', note: 'a'.repeat(70) }).valid, false);

    // Bekleme (wait) olayı, özel saat ve gün bitişini aşan ziyaret (computeRemainingReplan)
    const dayOpen = { open: '10:00', close: '18:00', closed: false };
    const waitReplan = computeRemainingReplan({
      remainingVisits: [
        {
          eventId: 1,
          venue: {
            id: 1,
            name: 'Özel Saatli Mekan',
            defaultVisitMinutes: 120,
            openingHours: { mon: dayOpen, tue: dayOpen, wed: dayOpen, thu: dayOpen, fri: dayOpen, sat: dayOpen, sun: dayOpen },
            seasonStart: null,
            seasonEnd: null,
            specialTimeStart: '11:00',
            specialTimeEnd: '15:00',
          },
          visitMinutes: 120,
          visitStatus: 'pending',
        },
      ],
      startFromMin: 9 * 60,
      dayStartMin: 9 * 60,
      dayEndMin: 12 * 60,
      isoDate: '2026-12-12',
      defaultTransportMode: 'walking',
      lunchConfig: { enabled: false },
      lunchAlreadyTaken: true,
      prevVenue: null,
      getTransition: () => null,
    });
    assert.equal(waitReplan.events[0].eventType, 'wait');
    assert.equal(waitReplan.conflictVisits.length, 1);
    assert.equal(waitReplan.conflictVisits[0].shortenToMinutes, 60);
  });
});
