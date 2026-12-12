/**
 * GeziRota k6 Yük ve Performans Test Senaryosu (NFR-01, NFR-02, NFR-03)
 *
 * Kurulum ve çalıştırma:
 *   BASE_URL=http://localhost:3001 DEMO_PASSWORD=<seed_demo_password> k6 run perf/k6-load-test.js
 *
 * Hedefler:
 *   - FR-07 (Mekan listeleme, 20 eş zamanlı kullanıcı): p(95) <= 2000 ms (NFR-01 / NFR-02)
 *   - FR-15 (Otomatik rota, 20 eş zamanlı kullanıcı): p(95) <= 3000 ms (NFR-01)
 *   - FR-17 (Plan düzenleme, tek kullanıcı >= 30 tekrar): p(95) <= 2000 ms (NFR-03)
 *   - FR-33 (Gecikme/atlama yeniden planlama, tek kullanıcı >= 30 tekrar): p(95) <= 2000 ms (NFR-03)
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const DEMO_PASSWORD = __ENV.DEMO_PASSWORD || 'DemoSeed2026';

const fr07Duration = new Trend('fr07_venue_list_ms', true);
const fr15Duration = new Trend('fr15_auto_route_ms', true);
const fr17Duration = new Trend('fr17_plan_edit_ms', true);
const fr33Duration = new Trend('fr33_replan_ms', true);

export const options = {
  scenarios: {
    concurrent_20_fr07_and_fr15: {
      executor: 'per-vu-iterations',
      vus: 20,
      iterations: 3,
      exec: 'concurrentUserFlow',
      maxDuration: '2m',
    },
    single_user_fr17_35x: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 35,
      exec: 'singleUserPlanEdit',
      startTime: '15s',
      maxDuration: '2m',
    },
    single_user_fr33_35x: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 35,
      exec: 'singleUserReplan',
      startTime: '30s',
      maxDuration: '2m',
    },
  },
  thresholds: {
    fr07_venue_list_ms: ['p(95)<=2000'],
    fr15_auto_route_ms: ['p(95)<=3000'],
    fr17_plan_edit_ms: ['p(95)<=2000'],
    fr33_replan_ms: ['p(95)<=2000'],
    http_req_failed: ['rate<0.01'],
  },
};

function loginAs(email) {
  const res = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ email, password: DEMO_PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(res, { 'login 200': (r) => r.status === 200 });
}

export function setup() {
  loginAs('ayse@gezirota.local');

  // İstanbul mekanlarını çek
  const venuesRes = http.get(`${BASE_URL}/api/venues?city=%C4%B0stanbul&sort=rating`);
  const venues = venuesRes.json('venues') || [];
  const sampleVenueIds = venues.slice(0, 6).map((v) => v.id);

  // FR-15 ve FR-17 için örnek gezi
  const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const tripRes = http.post(
    `${BASE_URL}/api/trips`,
    JSON.stringify({
      name: 'k6 Performans Gezisi',
      city: 'İstanbul',
      startDate: tomorrow,
      endDate: tomorrow,
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  const tripId = tripRes.json('trip.id');
  for (const vid of sampleVenueIds) {
    http.post(`${BASE_URL}/api/trips/${tripId}/list`, JSON.stringify({ venueId: vid }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
  http.post(`${BASE_URL}/api/trips/${tripId}/route`, JSON.stringify({}), {
    headers: { 'Content-Type': 'application/json' },
  });

  // Mevcut Devam Ediyor seed gezisi (FR-33 için)
  const tripsList = http.get(`${BASE_URL}/api/trips`);
  const active = tripsList.json('activeTrips') || [];
  const inProgressTrip = active.find((t) => t.status === 'in_progress') || active[0];

  return {
    tripId,
    inProgressTripId: inProgressTrip ? inProgressTrip.id : tripId,
  };
}

export function concurrentUserFlow(data) {
  loginAs('mehmet@gezirota.local');

  const rList = http.get(`${BASE_URL}/api/venues?city=%C4%B0stanbul&sort=rating`);
  fr07Duration.add(rList.timings.duration);
  check(rList, { 'FR-07 200': (r) => r.status === 200 });

  const rRoute = http.post(
    `${BASE_URL}/api/trips/${data.tripId}/route`,
    JSON.stringify({ confirmOverwrite: true }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  fr15Duration.add(rRoute.timings.duration);
  check(rRoute, { 'FR-15 200': (r) => r.status === 200 });

  sleep(0.2);
}

export function singleUserPlanEdit(data) {
  loginAs('ayse@gezirota.local');
  const rEdit = http.post(
    `${BASE_URL}/api/trips/${data.tripId}/plan/edit`,
    JSON.stringify({ type: 'reorder', dayIndex: 1, fromIndex: 0, toIndex: 1 }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  fr17Duration.add(rEdit.timings.duration);
  check(rEdit, { 'FR-17 200': (r) => r.status === 200 });
}

export function singleUserReplan(data) {
  loginAs('ayse@gezirota.local');
  const todayRes = http.get(`${BASE_URL}/api/trips/${data.inProgressTripId}/today`);
  if (todayRes.status !== 200) return;

  const events = todayRes.json('events') || [];
  const pending = events.find((e) => e.eventType === 'visit' && e.visitStatus === 'pending');
  if (!pending) return;

  const rSkip = http.post(
    `${BASE_URL}/api/trips/${data.inProgressTripId}/tracking`,
    JSON.stringify({ action: 'skip', eventId: pending.id }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  fr33Duration.add(rSkip.timings.duration);
  check(rSkip, { 'FR-33 skip 200': (r) => r.status === 200 });

  // Sonraki yineleme için geri al (RR-18)
  http.post(
    `${BASE_URL}/api/trips/${data.inProgressTripId}/tracking`,
    JSON.stringify({ action: 'undo' }),
    { headers: { 'Content-Type': 'application/json' } },
  );
}
