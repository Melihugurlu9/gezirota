import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSPORT_MODES } from '../src/businessRules.js';
import {
  BR10_AVERAGE_EXPLANATION,
  checkVisitConstraints,
  computeAverageTravelMinutes,
  computeRealTravelMinutes,
  isDateInSeason,
  isLongWalk,
  validateSpeedSettingInput,
  validateVenueInput,
} from '../src/venueValidation.js';

function makeValidHours() {
  return {
    mon: { closed: false, open: '09:00', close: '18:00' },
    tue: { closed: false, open: '09:00', close: '18:00' },
    wed: { closed: false, open: '09:00', close: '18:00' },
    thu: { closed: false, open: '09:00', close: '18:00' },
    fri: { closed: false, open: '09:00', close: '18:00' },
    sat: { closed: false, open: '09:00', close: '18:00' },
    sun: { closed: false, open: '09:00', close: '18:00' },
  };
}

describe('M2 Mekan Alan Doğrulamaları (FR-09, BR-05, BR-06, BR-07)', () => {
  it('Enlem (35.0–43.0), boylam (25.0–45.0) ve 15 dk katı ziyaret süresini doğrular', () => {
    const invalid = validateVenueInput({
      name: 'Test Mekanı',
      city: 'Antalya',
      category: 'Müze',
      latitude: 34.9,
      longitude: 45.1,
      openingHours: makeValidHours(),
      defaultVisitMinutes: 20, // 15'in katı değil
      ticketPriceTl: 100.123, // 2 ondalıktan fazla
    });
    assert.equal(invalid.valid, false);
    assert.ok(invalid.fieldErrors.latitude);
    assert.ok(invalid.fieldErrors.longitude);
    assert.ok(invalid.fieldErrors.defaultVisitMinutes);
    assert.ok(invalid.fieldErrors.ticketPriceTl);
  });

  it('Plaj ve koy kategorisinde boş mevsim kısıtını otomatik 01.05–31.10 olarak atar (BR-07)', () => {
    const res = validateVenueInput({
      name: 'Yeni Koy',
      city: 'Muğla',
      category: 'Plaj ve koy',
      latitude: 36.7,
      longitude: 28.6,
      openingHours: makeValidHours(),
      defaultVisitMinutes: 120,
      ticketPriceTl: 0,
    });
    assert.equal(res.valid, true);
    assert.equal(res.sanitized.seasonStart, '01.05');
    assert.equal(res.sanitized.seasonEnd, '31.10');
  });

  it('Mevsim sınır değerlerini (30.04, 01.05, 31.10, 01.11) doğru denetler (BR-07)', () => {
    assert.equal(isDateInSeason('2027-04-30', '01.05', '31.10'), false);
    assert.equal(isDateInSeason('2027-05-01', '01.05', '31.10'), true);
    assert.equal(isDateInSeason('2027-10-31', '01.05', '31.10'), true);
    assert.equal(isDateInSeason('2027-11-01', '01.05', '31.10'), false);
  });

  it('Özel saat aralığının varsayılan ziyaret süresinden kısa olmasını ve tüm günlerin kapalı olmasını reddeder', () => {
    const allClosed = {};
    for (const key of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
      allClosed[key] = { closed: true };
    }
    const res = validateVenueInput({
      name: 'Balon Alanı',
      city: 'Nevşehir (Kapadokya)',
      category: 'Deneyim',
      latitude: 38.64,
      longitude: 34.83,
      openingHours: allClosed,
      defaultVisitMinutes: 150,
      specialTimeStart: '05:00',
      specialTimeEnd: '07:00', // 120 dk < 150 dk
      ticketPriceTl: 1000,
    });
    assert.equal(res.valid, false);
    assert.ok(res.fieldErrors.openingHours);
    assert.ok(res.fieldErrors.specialTime);
  });

  it('Ziyaret saat/kapalı gün kısıtı kontrolünü (FR-09.4) doğru yapar', () => {
    const hours = makeValidHours();
    hours.mon = { closed: true, open: null, close: null };
    // 2026-12-14 Pazartesi
    const monCheck = checkVisitConstraints({
      isoDate: '2026-12-14',
      startTime: '10:00',
      endTime: '11:00',
      openingHours: hours,
    });
    assert.equal(monCheck.valid, false);
    assert.ok(monCheck.issues.some((i) => i.includes('Pazartesi')));
  });
});

describe('M4 Ulaşım Süre Hesaplamaları ve FR-29.3 (BR-08, BR-09, BR-10, Ek B)', () => {
  it('Ek B.3: Araçla geçişte saniyeyi yukarı yuvarlar ve sabit 10 dk park payı ekler (BR-09)', () => {
    const res = computeRealTravelMinutes(721, TRANSPORT_MODES.DRIVING);
    assert.equal(res.baseMinutes, 13);
    assert.equal(res.parkingMinutes, 10);
    assert.equal(res.totalMinutes, 23);
  });

  it('Ek B.2: BR-10 ortalama değer formülü ile toplu taşıma süresini hesaplar (10,2 km -> 51 dk)', () => {
    const res = computeAverageTravelMinutes(10200, 15, 10);
    assert.equal(res.baseMinutes, 41);
    assert.equal(res.fixedMinutes, 10);
    assert.equal(res.totalMinutes, 51);
    assert.ok(BR10_AVERAGE_EXPLANATION.includes('Ortalama değer'));
  });

  it('BR-08: Uzun yürüyüş eşiği 29/30 dk false, 31 dk true döner', () => {
    assert.equal(isLongWalk(29), false);
    assert.equal(isLongWalk(30), false);
    assert.equal(isLongWalk(31), true);
  });

  it('FR-29.3 & RR-24: Hız aralıklarını doğrular ve araç sabit payını 10 dk sabit tutar', () => {
    assert.equal(
      validateSpeedSettingInput(TRANSPORT_MODES.DRIVING, { speedKmh: 25, fixedMinutes: 10 }).valid,
      true,
    );
    assert.equal(
      validateSpeedSettingInput(TRANSPORT_MODES.DRIVING, { speedKmh: 25, fixedMinutes: 15 }).valid,
      false,
    );
    assert.equal(
      validateSpeedSettingInput(TRANSPORT_MODES.WALKING, { speedKmh: 8.0, fixedMinutes: 0 }).valid,
      false,
    );
    assert.equal(
      validateSpeedSettingInput(TRANSPORT_MODES.TRANSIT, { speedKmh: 18.0, fixedMinutes: 15 }).valid,
      true,
    );
  });
});
