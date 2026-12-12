import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  haversineDistanceMeters,
  validateChatMessage,
  validateReviewInput,
  validateJoinRequestInput,
  validateMeetingPointInput,
  computeRemainingReplan,
} from '../src/trackingAndSocial.js';

function makeVenue(id, name, open = '09:00', close = '17:00', defaultVisitMinutes = 90) {
  const day = { open, close, closed: false };
  return {
    id,
    name,
    defaultVisitMinutes,
    openingHours: {
      mon: day,
      tue: day,
      wed: day,
      thu: day,
      fri: day,
      sat: day,
      sun: day,
    },
    seasonStart: null,
    seasonEnd: null,
    specialTimeStart: null,
    specialTimeEnd: null,
  };
}

describe('M6/M7/M8 Saf Yardımcılar Birim Testleri', () => {
  it('FR-35: haversineDistanceMeters 150m yakınlık sınırını doğru ölçer', () => {
    // Sultanahmet Civarı: aynı nokta = 0
    assert.equal(haversineDistanceMeters(41.0086, 28.9802, 41.0086, 28.9802), 0);
    // ~0.001 derece enlem yaklaşık ~111m (< 150m)
    const d111 = haversineDistanceMeters(41.0086, 28.9802, 41.0096, 28.9802);
    assert.ok(d111 > 100 && d111 <= 150, `Beklenen 100-150m arası, gelen ${d111}`);
    // ~0.002 derece enlem yaklaşık ~222m (> 150m)
    const d222 = haversineDistanceMeters(41.0086, 28.9802, 41.0106, 28.9802);
    assert.ok(d222 > 150 && d222 < 250, `Beklenen >150m, gelen ${d222}`);
  });

  it('FR-43.2: validateChatMessage boş, 1..500 ve >500 karakter sınırlarını uygular', () => {
    assert.equal(validateChatMessage('   ').valid, false);
    assert.equal(validateChatMessage(null).valid, false);
    assert.equal(validateChatMessage('  a  ').valid, true);
    assert.equal(validateChatMessage('  a  ').text, 'a');
    assert.equal(validateChatMessage('x'.repeat(500)).valid, true);
    assert.equal(validateChatMessage('x'.repeat(501)).valid, false);
  });

  it('FR-47.2 & BR-15: validateReviewInput puan (1-5) ve yorum (boş veya 10-500) sınırlarını uygular', () => {
    assert.equal(validateReviewInput({ rating: 0, comment: '' }).valid, false);
    assert.equal(validateReviewInput({ rating: 6, comment: '' }).valid, false);
    assert.equal(validateReviewInput({ rating: 3.5, comment: '' }).valid, false);
    assert.equal(validateReviewInput({ rating: 5, comment: '' }).valid, true);
    assert.equal(validateReviewInput({ rating: 5, comment: '' }).sanitized.comment, null);
    assert.equal(validateReviewInput({ rating: 4, comment: 'Kısa' }).valid, false);
    assert.equal(validateReviewInput({ rating: 4, comment: '1234567890' }).valid, true);
    assert.equal(validateReviewInput({ rating: 4, comment: 'a'.repeat(501) }).valid, false);
  });

  it('FR-39.1 & FR-44.1: katılma isteği ve buluşma noktası doğrulaması', () => {
    assert.equal(
      validateJoinRequestInput({ ageGroup: '18-64', isStudent: true, note: 'Merhaba' }).valid,
      true,
    );
    assert.equal(
      validateJoinRequestInput({ ageGroup: 'gecersiz', isStudent: false, note: 'x' }).valid,
      false,
    );
    assert.equal(
      validateJoinRequestInput({ ageGroup: '18-64', isStudent: false, note: 'a'.repeat(201) }).valid,
      false,
    );

    assert.equal(
      validateMeetingPointInput({
        latitude: 41.0086,
        longitude: 28.9802,
        meetingTime: '14:30',
        note: 'Ana kapı önü',
      }).valid,
      true,
    );
    assert.equal(
      validateMeetingPointInput({
        latitude: 95,
        longitude: 28.98,
        meetingTime: '14:30',
        note: '',
      }).valid,
      false,
    );
    assert.equal(
      validateMeetingPointInput({
        latitude: 41.0,
        longitude: 28.98,
        meetingTime: '25:00',
        note: '',
      }).valid,
      false,
    );
  });

  it('FR-33.2: computeRemainingReplan sırayı korur, 14:00 sonrası öğle molasını kaldırır ve çakışma/kısaltma hesaplar', () => {
    const v1 = makeVenue(1, 'Mekan A', '09:00', '16:30', 90);
    const v2 = makeVenue(2, 'Mekan B', '09:00', '17:00', 120);

    // 14:15'te başlıyor => 14:00 sonrası öğle molası kaldırılmalı (lunchRemoved=true)
    const replanLate = computeRemainingReplan({
      remainingVisits: [
        { eventId: 10, venue: v1, visitMinutes: 90, visitStatus: 'pending' },
        { eventId: 11, venue: v2, visitMinutes: 120, visitStatus: 'pending' },
      ],
      startFromMin: 14 * 60 + 15,
      dayStartMin: 9 * 60,
      dayEndMin: 20 * 60,
      isoDate: '2026-12-12',
      defaultTransportMode: 'walking',
      lunchConfig: { enabled: true, durationMinutes: 60 },
      lunchAlreadyTaken: false,
      prevVenue: null,
      getTransition: () => ({ durationMinutes: 15, distanceMeters: 1000, source: 'ors', available: true }),
    });

    assert.equal(replanLate.lunchRemoved, true);
    assert.equal(replanLate.events.some((e) => e.eventType === 'lunch'), false);
    // Mekan A: 14:15 - 15:45 (kapanış 16:30, sorun yok)
    // Geçiş: 15:45 - 16:00
    // Mekan B: 16:00 - 18:00 (kapanış 17:00 => çakışma, 60 dk kısaltılabilir!)
    assert.equal(replanLate.conflictVisits.length, 1);
    assert.equal(replanLate.conflictVisits[0].eventId, 11);
    assert.equal(replanLate.conflictVisits[0].shortenToMinutes, 60);

    // 13:50'de başlıyor => 14:00 sınırından önce olduğu için öğle molası eklenmeli
    const replanBefore14 = computeRemainingReplan({
      remainingVisits: [{ eventId: 10, venue: v1, visitMinutes: 60, visitStatus: 'pending' }],
      startFromMin: 13 * 60 + 50,
      dayStartMin: 9 * 60,
      dayEndMin: 20 * 60,
      isoDate: '2026-12-12',
      defaultTransportMode: 'walking',
      lunchConfig: { enabled: true, durationMinutes: 60 },
      lunchAlreadyTaken: false,
      prevVenue: null,
      getTransition: () => ({ durationMinutes: 10, distanceMeters: 500, source: 'ors', available: true }),
    });

    assert.equal(replanBefore14.lunchRemoved, false);
    assert.equal(replanBefore14.events.some((e) => e.eventType === 'lunch'), true);
    const lunchEvt = replanBefore14.events.find((e) => e.eventType === 'lunch');
    assert.equal(lunchEvt.startTime, '13:50');
    assert.equal(lunchEvt.endTime, '14:50');
  });
});
