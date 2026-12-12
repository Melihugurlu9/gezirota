import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { getPool, closePool, query } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { runSeed } from '../../src/db/seed.js';
import { resetClock, setClock } from '../../src/utils/clock.js';
import { processAutomaticTripTransitions } from '../../src/services/tripService.js';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

describe('Faz 5 NFR-05/06/19 Güvenlik ve SC-06 Sunucu Kapsam Entegrasyon Testleri', { skip: !hasDb }, () => {
  let app;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.MOCK_EXTERNAL_SERVICES = 'true';
    process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'AdminSeed2026';
    process.env.SEED_DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'DemoSeed2026';
    await runMigrations(getPool());
    app = createApp();
  });

  beforeEach(async () => {
    resetClock();
    setClock('2026-12-12T10:00:00+03:00');
    await query(
      `TRUNCATE TABLE
         route_geometries, trip_messages, trip_locations, trip_meeting_points,
         trip_venue_suggestions, trip_member_removals,
         plan_events, trip_days, trip_list_items, reviews,
         ors_quota_usage, transport_sync_status, travel_times, venues,
         join_requests, trip_people, trips, notifications, sessions, users
       RESTART IDENTITY CASCADE`,
    );
    await query(
      `INSERT INTO transport_speed_settings (transport_mode, speed_kmh, fixed_minutes)
       VALUES
         ('walking', 4.50, 0),
         ('cycling', 14.00, 0),
         ('driving', 25.00, 10),
         ('transit', 15.00, 10)
       ON CONFLICT (transport_mode)
       DO UPDATE SET speed_kmh = EXCLUDED.speed_kmh, fixed_minutes = EXCLUDED.fixed_minutes`,
    );
    await runSeed(getPool());
  });

  after(async () => {
    resetClock();
    await closePool();
  });

  async function loginAs(email, password) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password });
    assert.equal(res.status, 200);
    return { agent, user: res.body.user };
  }

  async function createPlannedTrip(ownerAgent, city = 'İstanbul', startDate = '2026-12-13', endDate = '2026-12-13') {
    const tripRes = await ownerAgent.post('/api/trips').send({
      name: 'Güvenlik Test Gezisi',
      city,
      startDate,
      endDate,
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
    });
    assert.equal(tripRes.status, 201);
    const tripId = tripRes.body.trip.id;

    const venuesRes = await ownerAgent.get(`/api/venues?city=${encodeURIComponent(city)}&sort=name`);
    assert.equal(venuesRes.status, 200);
    const venues = venuesRes.body.venues.slice(0, 4);
    for (const v of venues) {
      const addRes = await ownerAgent.post(`/api/trips/${tripId}/list`).send({ venueId: v.id });
      assert.equal(addRes.status, 201);
    }
    const routeRes = await ownerAgent.post(`/api/trips/${tripId}/route`).send({});
    assert.equal(routeRes.status, 200);
    const approveRes = await ownerAgent
      .post(`/api/trips/${tripId}/approve`)
      .send({ confirmUnplaced: true });
    assert.equal(approveRes.status, 200);
    return { tripId, venues };
  }

  it('NFR-05 & NFR-19: M1–M8 tam yetki matrisi (401/403) ve önizleme/keşfet veri sızıntısı engeli', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const adminPass = process.env.SEED_ADMIN_PASSWORD;
    const { agent: ayse } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: mehmet } = await loginAs('mehmet@gezirota.local', demoPass);
    const { agent: zeynep } = await loginAs('zeynep@gezirota.local', demoPass);
    const { agent: admin } = await loginAs('yonetici@gezirota.local', adminPass);

    const { tripId } = await createPlannedTrip(ayse, 'İstanbul', '2026-12-13', '2026-12-13');

    // Mehmet üye olsun
    const visLink = await ayse.patch(`/api/trips/${tripId}/visibility`).send({ visibility: 'link' });
    assert.equal(visLink.status, 200);
    const shareCode = visLink.body.shareCode;

    // NFR-19: link görünürlükteki gezi ID ile önizlemede 403, paylaşım kodu ile yalnız beyaz liste alanları döner
    assert.equal((await zeynep.get(`/api/trips/${tripId}/preview`)).status, 403);
    const codePrev = await zeynep.get(`/api/trips/preview/code/${shareCode}`);
    assert.equal(codePrev.status, 200);
    const allowedPreviewKeys = new Set([
      'tripId',
      'name',
      'city',
      'startDate',
      'endDate',
      'transportMode',
      'ownerName',
      'peopleCount',
      'availableSpots',
      'status',
      'days',
      'actionState',
      'pendingRequestId',
      'cooldownHoursRemaining',
    ]);
    for (const k of Object.keys(codePrev.body)) {
      assert.ok(allowedPreviewKeys.has(k), `NFR-19 izin verilmeyen alan: ${k}`);
    }
    for (const forbidden of [
      'dailyStartTime',
      'dailyEndTime',
      'budgetTl',
      'ticketPriceTl',
      'people',
      'guests',
      'email',
      'passwordHash',
      'events',
      'messages',
      'locations',
      'meetingPoint',
      'polylines',
    ]) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(codePrev.body, forbidden),
        false,
        `NFR-19 sızıntı: ${forbidden}`,
      );
    }

    const noCodeJoin = await mehmet.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: false,
    });
    assert.equal(noCodeJoin.status, 403);

    const jrMehmet = await mehmet.post(`/api/trips/${tripId}/join-requests`).send({
      shareCode,
      ageGroup: '18-64',
      isStudent: false,
      note: 'Katılıyorum',
    });
    assert.equal(jrMehmet.status, 201);
    await ayse
      .post(`/api/trips/${tripId}/join-requests/${jrMehmet.body.request.id}/decision`)
      .send({ decision: 'accept' });

    // Oturumsuz (401) kontrolleri
    const anonEndpoints = [
      ['get', '/api/profile'],
      ['get', '/api/discover'],
      ['get', `/api/trips/${tripId}/plan`],
      ['get', `/api/trips/${tripId}/today`],
      ['get', `/api/trips/${tripId}/map`],
      ['get', `/api/trips/${tripId}/chat`],
      ['get', `/api/trips/${tripId}/locations`],
      ['get', `/api/trips/${tripId}/summary`],
      ['get', `/api/trips/${tripId}/summary/pdf`],
      ['post', `/api/trips/${tripId}/tracking`],
      ['patch', `/api/trips/${tripId}/visibility`],
      ['put', `/api/trips/${tripId}/meeting-point`],
      ['get', '/api/admin/reviews'],
      ['get', '/api/admin/transport'],
    ];
    for (const [method, url] of anonEndpoints) {
      const r = await request(app)[method](url);
      assert.equal(r.status, 401, `${method.toUpperCase()} ${url} için 401 beklenir`);
    }

    // Yönetici (403) gezgin ve gezi uç noktalarına erişemez
    for (const [method, url] of [
      ['get', '/api/discover'],
      ['get', `/api/trips/${tripId}/plan`],
      ['get', `/api/trips/${tripId}/today`],
      ['get', `/api/trips/${tripId}/map`],
      ['get', `/api/trips/${tripId}/chat`],
      ['get', `/api/trips/${tripId}/summary`],
      ['post', '/api/trips'],
    ]) {
      const r = await admin[method](url);
      assert.equal(r.status, 403, `Admin ${method.toUpperCase()} ${url} için 403 beklenir`);
    }

    // İlgisiz gezgin Zeynep (403) gezi plan/sohbet/harita/özet/takip uç noktalarına erişemez
    for (const [method, url] of [
      ['get', `/api/trips/${tripId}/plan`],
      ['get', `/api/trips/${tripId}/today`],
      ['get', `/api/trips/${tripId}/map`],
      ['get', `/api/trips/${tripId}/chat`],
      ['get', `/api/trips/${tripId}/locations`],
      ['get', `/api/trips/${tripId}/summary`],
      ['post', `/api/trips/${tripId}/tracking`],
    ]) {
      const r = await zeynep[method](url);
      assert.equal(r.status, 403, `Dış kullanıcı ${method.toUpperCase()} ${url} için 403 beklenir`);
    }

    // Üye Mehmet (403) yalnız Gezi Sahibine ait işlemlerde engellenir
    for (const [method, url] of [
      ['post', `/api/trips/${tripId}/tracking`],
      ['patch', `/api/trips/${tripId}/visibility`],
      ['put', `/api/trips/${tripId}/meeting-point`],
      ['post', `/api/trips/${tripId}/join-requests/1/decision`],
      ['delete', `/api/trips/${tripId}/members/1`],
    ]) {
      const r = await mehmet[method](url).send({});
      assert.equal(r.status, 403, `Üye ${method.toUpperCase()} ${url} için 403 beklenir`);
    }

    // Gezgin yönetici uç noktalarına (403) erişemez
    assert.equal((await ayse.get('/api/admin/reviews')).status, 403);
    assert.equal((await ayse.get('/api/admin/transport')).status, 403);
  });

  it('NFR-06: SQL injection, XSS yükleri ve Helmet güvenlik başlıkları güvenli biçimde işlenir', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const { agent: ayse } = await loginAs('ayse@gezirota.local', demoPass);

    // Helmet güvenlik başlıkları
    const healthRes = await request(app).get('/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers['x-content-type-options'], 'nosniff');

    // SQLi yükleri parametreyle zararsız işlenir
    const sqliLogin = await request(app).post('/api/auth/login').send({
      email: "' OR '1'='1",
      password: "'; DROP TABLE users; --",
    });
    assert.equal(sqliLogin.status, 401);

    const sqliSearch = await ayse.get(
      `/api/venues?city=${encodeURIComponent('İstanbul')}&search=${encodeURIComponent("'; DROP TABLE venues; --")}`,
    );
    assert.equal(sqliSearch.status, 200);

    // Tabloların sağlam kaldığını doğrula
    const usersCount = await query('SELECT COUNT(*)::int AS cnt FROM users');
    assert.ok(usersCount.rows[0].cnt >= 4);

    // XSS yükleri sohbet/gezi adında HTML çalıştırmadan düz metin döner (500 vermez)
    const xssPayload = '<img src=x onerror=alert(1)>';
    const tripRes = await ayse.post('/api/trips').send({
      name: `Gezi ${xssPayload}`,
      city: 'İstanbul',
      startDate: '2026-12-20',
      endDate: '2026-12-20',
      ownerAgeGroup: '18-64',
    });
    assert.equal(tripRes.status, 201);
    const tid = tripRes.body.trip.id;

    const chatRes = await ayse.post(`/api/trips/${tid}/chat`).send({ body: xssPayload });
    assert.equal(chatRes.status, 201);
    assert.equal(chatRes.body.message.body, xssPayload);
  });

  it('SC-06 sunucu kapsamı: profil istekleri, geri çekme, ayrılma, öneri kararları, yönetici yorum listesi ve M6 takip dalları', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const adminPass = process.env.SEED_ADMIN_PASSWORD;
    const { agent: ayse } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: mehmet } = await loginAs('mehmet@gezirota.local', demoPass);
    const { agent: zeynep } = await loginAs('zeynep@gezirota.local', demoPass);
    const { agent: admin } = await loginAs('yonetici@gezirota.local', adminPass);

    // Taslak gezide üye önerisi ve sahip kararı (accept / reject)
    const { tripId, venues } = await createPlannedTrip(ayse, 'İstanbul', '2026-12-13', '2026-12-13');
    await ayse.patch(`/api/trips/${tripId}/visibility`).send({ visibility: 'public' });

    // Zeynep istek atıp geri çeker, profilde görür
    const jrZeynep = await zeynep.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: true,
      note: 'Geri çekilecek',
    });
    assert.equal(jrZeynep.status, 201);
    const profZ = await zeynep.get('/api/profile');
    assert.equal(profZ.status, 200);
    assert.ok(profZ.body.joinRequests.some((r) => r.id === jrZeynep.body.request.id));

    const withdrawRes = await zeynep.delete(`/api/join-requests/${jrZeynep.body.request.id}`);
    assert.equal(withdrawRes.status, 200);
    assert.equal(withdrawRes.body.status, 'withdrawn');

    // Mehmet katılır, öneri gönderir, sahip kabul/ret verir, sonra Mehmet ayrılır
    const jrMehmet = await mehmet.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: false,
    });
    await ayse
      .post(`/api/trips/${tripId}/join-requests/${jrMehmet.body.request.id}/decision`)
      .send({ decision: 'accept' });

    const allVenues = (await ayse.get('/api/venues?city=%C4%B0stanbul')).body.venues;
    const extras = allVenues.filter((v) => !venues.some((u) => u.id === v.id)).slice(0, 2);
    const s1 = await mehmet.post(`/api/trips/${tripId}/suggestions`).send({ venueId: extras[0].id });
    const s2 = await mehmet.post(`/api/trips/${tripId}/suggestions`).send({ venueId: extras[1].id });
    assert.equal(s1.status, 201);
    assert.equal(s2.status, 201);

    const decAccept = await ayse
      .post(`/api/trips/${tripId}/suggestions/${s1.body.suggestionId}/decision`)
      .send({ decision: 'accept' });
    assert.equal(decAccept.status, 200);
    const decReject = await ayse
      .post(`/api/trips/${tripId}/suggestions/${s2.body.suggestionId}/decision`)
      .send({ decision: 'reject' });
    assert.equal(decReject.status, 200);

    const leaveRes = await mehmet.delete(`/api/trips/${tripId}/members/me`);
    assert.equal(leaveRes.status, 200);
    assert.equal(leaveRes.body.left, true);

    // Yönetici yorum listesi (GET /api/admin/reviews)
    const adminRevRes = await admin.get('/api/admin/reviews');
    assert.equal(adminRevRes.status, 200);
    assert.ok(Array.isArray(adminRevRes.body.reviews));

    // M6 takip dalları: sıra atlama (requiresSkipChoice -> move_end), aktif ziyaret varken ikinci check_in (requiresConfirmation), replan_resolve shorten & remove
    setClock('2026-12-13T09:00:00+03:00');
    await processAutomaticTripTransitions();
    const { agent: ayseLive } = await loginAs('ayse@gezirota.local', demoPass);

    const today1 = await ayseLive.get(`/api/trips/${tripId}/today`);
    const visits = today1.body.events.filter((e) => e.eventType === 'visit');
    assert.ok(visits.length >= 3);

    // İkinci sıradaki mekana doğrudan check_in -> requiresSkipChoice
    const skipPrompt = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: visits[1].id,
    });
    assert.equal(skipPrompt.status, 200);
    assert.equal(skipPrompt.body.requiresSkipChoice, true);

    // move_end seçerek ilk mekanı gün sonuna al
    const movedEnd = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: visits[1].id,
      skipAction: 'move_end',
    });
    assert.equal(movedEnd.status, 200);
    assert.ok(movedEnd.body.checkedInEvent);

    // Aktif Buradayım varken başka mekana check_in -> requiresConfirmation
    const nextPend = movedEnd.body.events.find((e) => e.eventType === 'visit' && e.visitStatus === 'pending');
    const confPrompt = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: nextPend.id,
      skipAction: 'skip',
    });
    assert.equal(confPrompt.status, 200);
    assert.equal(confPrompt.body.requiresConfirmation, true);

    // Geç çıkış -> replan_resolve shorten & remove dalları
    const activeEvt = movedEnd.body.checkedInEvent;
    setClock('2026-12-13T18:15:00+03:00');
    const lateCo = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_out',
      eventId: activeEvt.id,
    });
    assert.equal(lateCo.status, 200);
    const pendingAfter = lateCo.body.events.filter((e) => e.eventType === 'visit' && e.visitStatus === 'pending');
    if (pendingAfter.length > 0) {
      const shRes = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
        action: 'replan_resolve',
        eventId: pendingAfter[0].id,
        resolution: 'shorten',
        shortenToMinutes: 30,
      });
      assert.equal(shRes.status, 200);

      const remTarget = shRes.body.events.find((e) => e.eventType === 'visit' && e.visitStatus === 'pending');
      if (remTarget) {
        const rmRes = await ayseLive.post(`/api/trips/${tripId}/tracking`).send({
          action: 'replan_resolve',
          eventId: remTarget.id,
          resolution: 'remove',
        });
        assert.equal(rmRes.status, 200);
      }
    }
  });
});
