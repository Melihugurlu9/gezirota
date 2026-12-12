import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePersonVenueCost,
  computeTripBudget,
  getDiscountRate,
} from '../src/budgetCalculator.js';
import { validateDayTimeWindow, validateTripInput } from '../src/tripValidation.js';
import { generateAutoRoute, scheduleDay } from '../src/routePlanner.js';

function makeHours(overrides = {}) {
  return {
    mon: { closed: false, open: '09:00', close: '18:00' },
    tue: { closed: false, open: '09:00', close: '18:00' },
    wed: { closed: false, open: '09:00', close: '18:00' },
    thu: { closed: false, open: '09:00', close: '18:00' },
    fri: { closed: false, open: '09:00', close: '18:00' },
    sat: { closed: false, open: '09:00', close: '18:00' },
    sun: { closed: false, open: '09:00', close: '18:00' },
    ...overrides,
  };
}

describe('M5 Bütçe ve BR-12 Karar Tablosu (FR-30, RR-10)', () => {
  it('BR-12 karar tablosundaki 8 kuralın tamamını (300 TL tam bilet örneğiyle) doğru uygular', () => {
    assert.equal(getDiscountRate('0-6', false), 1.0);
    assert.equal(getDiscountRate('0-6', true), 1.0);
    assert.equal(getDiscountRate('7-17', false), 0.5);
    assert.equal(getDiscountRate('7-17', true), 0.5);
    assert.equal(getDiscountRate('18-64', false), 0.0);
    assert.equal(getDiscountRate('18-64', true), 0.5);
    assert.equal(getDiscountRate('65+', false), 0.5);
    assert.equal(getDiscountRate('65+', true), 0.5);

    assert.equal(computePersonVenueCost(300, '0-6', false), 0);
    assert.equal(computePersonVenueCost(300, '7-17', false), 150);
    assert.equal(computePersonVenueCost(300, '18-64', false), 300);
    assert.equal(computePersonVenueCost(300, '18-64', true), 150);
    assert.equal(computePersonVenueCost(300, '65+', false), 150);

    // Yarım kuruş yukarı yuvarlama (10.01 * 0.5 = 5.005 -> 5.01)
    assert.equal(computePersonVenueCost(10.01, '18-64', true), 5.01);
  });

  it('FR-30.5 bütçe eşitlikte uyarı vermez, +0,01 TL aşımda uyarı verir; üyeye diğer paylar gizlenir (FR-30.4)', () => {
    const people = [
      { id: 1, userId: 10, label: 'Ayşe', role: 'owner', ageGroup: '18-64', isStudent: true },
      { id: 2, userId: 20, label: 'Mehmet', role: 'member', ageGroup: '18-64', isStudent: false },
    ];
    const days = [
      { dayIndex: 1, visits: [{ eventId: 1, venueId: 5, ticketPriceTl: 200 }] },
    ];
    // Ayşe: 100 TL, Mehmet: 200 TL -> Toplam 300 TL
    const exact = computeTripBudget({ days, people, budgetTl: 300, viewerUserId: 10, isOwner: true });
    assert.equal(exact.totalCostTl, 300);
    assert.equal(exact.isOverBudget, false);
    assert.equal(exact.budgetWarning, null);

    const over = computeTripBudget({ days, people, budgetTl: 299.99, viewerUserId: 10, isOwner: true });
    assert.equal(over.isOverBudget, true);
    assert.ok(over.budgetWarning.includes('300,00 TL'));
    assert.ok(over.budgetWarning.includes('299,99 TL'));
    assert.ok(over.budgetWarning.includes('0,01 TL'));

    const memberView = computeTripBudget({ days, people, budgetTl: 299.99, viewerUserId: 20, isOwner: false });
    assert.equal(memberView.totalCostTl, 300);
    assert.equal(memberView.myShareTl, 200);
    assert.equal(memberView.personShares, null);
    assert.equal(memberView.budgetTl, null);
    assert.equal(memberView.budgetWarning, null);
  });
});

describe('M3 Gezi Tarih ve Zaman Aralığı Sınır Değerleri (BR-01, BR-02, BR-13)', () => {
  it('BR-01: 1-7 gün, dün reddi, bugün ve +180 kabul, +181 reddi', () => {
    const base = {
      name: 'Antalya Gezisi',
      city: 'Antalya',
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
    };
    const todayIso = '2026-12-12';

    assert.equal(
      validateTripInput({ ...base, startDate: '2026-12-11', endDate: '2026-12-11' }, { todayIso }).valid,
      false,
    );
    assert.equal(
      validateTripInput({ ...base, startDate: '2026-12-12', endDate: '2026-12-12' }, { todayIso }).valid,
      true, // 1 gün
    );
    assert.equal(
      validateTripInput({ ...base, startDate: '2026-12-12', endDate: '2026-12-18' }, { todayIso }).valid,
      true, // 7 gün
    );
    assert.equal(
      validateTripInput({ ...base, startDate: '2026-12-12', endDate: '2026-12-19' }, { todayIso }).valid,
      false, // 8 gün
    );
    // +180 gün: 2027-06-10
    assert.equal(
      validateTripInput({ ...base, startDate: '2027-06-10', endDate: '2027-06-10' }, { todayIso }).valid,
      true,
    );
    // +181 gün: 2027-06-11
    assert.equal(
      validateTripInput({ ...base, startDate: '2027-06-11', endDate: '2027-06-11' }, { todayIso }).valid,
      false,
    );
  });

  it('BR-02: 4-14 saat aralığı ve 23:45 bitiş sınırını doğrular', () => {
    assert.ok(validateDayTimeWindow('09:00', '12:45')); // 3 sa 45 dk
    assert.equal(validateDayTimeWindow('09:00', '13:00'), null); // 4 sa
    assert.equal(validateDayTimeWindow('09:00', '23:00'), null); // 14 sa
    assert.ok(validateDayTimeWindow('09:00', '23:15')); // 14 sa 15 dk
    assert.ok(validateDayTimeWindow('10:00', '23:59')); // 23:45 sonrası
    assert.ok(validateDayTimeWindow('09:05', '18:00')); // 15 dk katı değil
  });
});

describe('M3 Gün Zamanlama, BR-11 (RR-06/RR-22) ve Otomatik Rota (FR-15, Ek B.1)', () => {
  it('Ek B.1 gün planını birebir üretir (doluluk %62, öğle molası 12:38-13:38)', () => {
    const kaleici = {
      id: 1,
      name: 'Kaleiçi',
      category: 'Tarihi yer',
      status: 'active',
      defaultVisitMinutes: 90,
      ticketPriceTl: 0,
      openingHours: makeHours({ tue: { closed: false, open: '00:00', close: '23:59' } }),
    };
    const muze = {
      id: 2,
      name: 'Antalya Müzesi',
      category: 'Müze',
      status: 'active',
      defaultVisitMinutes: 90,
      ticketPriceTl: 300,
      openingHours: makeHours({ tue: { closed: false, open: '09:00', close: '19:00' } }),
    };
    const plaj = {
      id: 3,
      name: 'Konyaaltı Plajı',
      category: 'Plaj ve koy',
      status: 'active',
      defaultVisitMinutes: 120,
      ticketPriceTl: 0,
      seasonStart: '01.05',
      seasonEnd: '31.10',
      openingHours: makeHours({ tue: { closed: false, open: '08:00', close: '20:00' } }),
    };

    const getTransition = (fromId, toId) => {
      if (fromId === 1 && toId === 2) return { available: true, durationMinutes: 38, distanceMeters: 3100, source: 'real' };
      if (fromId === 2 && toId === 3) return { available: true, durationMinutes: 10, distanceMeters: 800, source: 'real' };
      return { available: true, durationMinutes: 15, distanceMeters: 1000, source: 'real' };
    };

    // 2027-06-15 Salı, mevsim içinde
    const sched = scheduleDay({
      dayIndex: 1,
      isoDate: '2027-06-15',
      startTime: '09:00',
      endTime: '20:00',
      visits: [{ venue: kaleici }, { venue: muze }, { venue: plaj }],
      defaultTransportMode: 'walking',
      getTransition,
    });

    assert.equal(sched.isValid, true);
    assert.equal(sched.visitCount, 3);
    assert.equal(sched.totalTransitionMinutes, 48);
    assert.equal(sched.occupancyPercent, 62);

    const lunch = sched.events.find((e) => e.eventType === 'lunch');
    assert.equal(lunch.startTime, '12:38');
    assert.equal(lunch.endTime, '13:38');

    const lastVisit = [...sched.events].reverse().find((e) => e.eventType === 'visit');
    assert.equal(lastVisit.startTime, '13:48');
    assert.equal(lastVisit.endTime, '15:48');
  });

  it('RR-06 & RR-22: Tam 12:00de biten etkinlikte öğle molası 12:00de başlar; 12:00de süren geçişte geçiş bitişinde başlar', () => {
    const vA = {
      id: 1,
      name: 'Mekan A',
      status: 'active',
      defaultVisitMinutes: 180,
      ticketPriceTl: 0,
      openingHours: makeHours(),
    };
    const vB = {
      id: 2,
      name: 'Mekan B',
      status: 'active',
      defaultVisitMinutes: 60,
      ticketPriceTl: 0,
      openingHours: makeHours(),
    };

    // Senaryo 1: 09:00 + 180 dk = tam 12:00'de bitiyor -> Mola 12:00-13:00 (RR-22)
    const exactNoon = scheduleDay({
      dayIndex: 1,
      isoDate: '2027-06-15',
      startTime: '09:00',
      endTime: '20:00',
      visits: [{ venue: vA }, { venue: vB }],
      defaultTransportMode: 'walking',
      getTransition: () => ({ available: true, durationMinutes: 15, distanceMeters: 1000, source: 'real' }),
    });
    const lunch1 = exactNoon.events.find((e) => e.eventType === 'lunch');
    assert.equal(lunch1.startTime, '12:00');
    assert.equal(lunch1.endTime, '13:00');

    // Senaryo 2: vA 165 dk (09:00-11:45), geçiş 30 dk (11:45-12:15) -> Mola geçiş bitişi 12:15'te başlar (RR-06)
    const vAshort = { ...vA, defaultVisitMinutes: 165 };
    const spanTransition = scheduleDay({
      dayIndex: 1,
      isoDate: '2027-06-15',
      startTime: '09:00',
      endTime: '20:00',
      visits: [{ venue: vAshort }, { venue: vB }],
      defaultTransportMode: 'walking',
      getTransition: () => ({ available: true, durationMinutes: 30, distanceMeters: 2000, source: 'real' }),
    });
    const lunch2 = spanTransition.events.find((e) => e.eventType === 'lunch');
    assert.equal(lunch2.startTime, '12:15');
    assert.equal(lunch2.endTime, '13:15');
  });

  it('FR-15: Deterministik otomatik rota oluşturur ve kalite alt sınırını korur', () => {
    const v1 = { id: 1, name: 'Mekan 1', status: 'active', defaultVisitMinutes: 60, ticketPriceTl: 0, openingHours: makeHours() };
    const v2 = { id: 2, name: 'Mekan 2', status: 'active', defaultVisitMinutes: 60, ticketPriceTl: 0, openingHours: makeHours() };
    const v3 = { id: 3, name: 'Mekan 3', status: 'active', defaultVisitMinutes: 60, ticketPriceTl: 0, openingHours: makeHours() };
    const vBadHours = {
      id: 4,
      name: 'Sabah Balonu',
      status: 'active',
      defaultVisitMinutes: 150,
      specialTimeStart: '05:00',
      specialTimeEnd: '08:00',
      ticketPriceTl: 0,
      openingHours: makeHours({ tue: { closed: false, open: '05:00', close: '09:00' } }),
    };

    const days = [{ dayIndex: 1, isoDate: '2027-06-15', startTime: '09:00', endTime: '20:00' }];
    const items = [
      { venue: v1, position: 1 },
      { venue: v2, position: 2 },
      { venue: v3, position: 3 },
      { venue: vBadHours, position: 4 },
    ];
    const getTransition = (a, b) => ({
      available: true,
      durationMinutes: a === 1 && b === 3 ? 5 : 20,
      distanceMeters: 1000,
      source: 'real',
    });

    const r1 = generateAutoRoute({ days, tripListVenues: items, defaultTransportMode: 'walking', getTransition });
    const r2 = generateAutoRoute({ days, tripListVenues: items, defaultTransportMode: 'walking', getTransition });

    assert.deepEqual(r1.schedules[0].events, r2.schedules[0].events);
    assert.equal(r1.unplaced.length, 1);
    assert.equal(r1.unplaced[0].venueName, 'Sabah Balonu');
    assert.ok(r1.unplaced[0].reason.includes('Açık olduğu saatler günlük zaman aralığınızla çakışmıyor'));

    // Kalite alt sınırı kontrolü: eklenme sırasına göre (1->2->3 = 20+20 = 40 dk) daha kötü olmamalı
    assert.ok(r1.schedules[0].totalTransitionMinutes <= 40);
  });
});
