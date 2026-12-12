import http from 'node:http';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { createApp } from '../../src/app.js';
import { getPool, closePool, query } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { runSeed } from '../../src/db/seed.js';
import { resetClock, setClock } from '../../src/utils/clock.js';
import { processAutomaticTripTransitions } from '../../src/services/tripService.js';
import { setOrsDirectionsMock, resetOrsDirectionsMock } from '../../src/services/orsClient.js';
import { initSocketServer, closeSocketServer } from '../../src/realtime/socketServer.js';
import { purgeHiddenLocations } from '../../src/services/groupService.js';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

describe('M6 Gezi Takibi, M7 Grup/Harita & M8 Özet/Değerlendirme Entegrasyon Testleri', { skip: !hasDb }, () => {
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
    resetOrsDirectionsMock();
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
    resetOrsDirectionsMock();
    await closePool();
  });

  async function loginAs(email, password) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ email, password });
    assert.equal(res.status, 200);
    return { agent, user: res.body.user };
  }

  async function createPlannedIstanbulTrip(ownerAgent, { startDate = '2026-12-13', endDate = '2026-12-14', transportMode = 'walking', venueLimit = 4 } = {}) {
    const tripRes = await ownerAgent.post('/api/trips').send({
      name: 'İstanbul Test Gezisi',
      city: 'İstanbul',
      startDate,
      endDate,
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode,
      ownerAgeGroup: '18-64',
      ownerIsStudent: false,
    });
    assert.equal(tripRes.status, 201);
    const tripId = tripRes.body.trip.id;

    const venuesRes = await ownerAgent.get('/api/venues?city=%C4%B0stanbul&sort=name');
    assert.equal(venuesRes.status, 200);
    const venues = venuesRes.body.venues.slice(0, venueLimit);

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
    assert.equal(approveRes.body.trip.status, 'planned');

    return { tripId, plan: approveRes.body, venues };
  }

  it('M6 (FR-31–FR-35): Buradayım, Ayrıldım, Atla (RR-04), 5dk geri alma (RR-18), çift gönderim (RR-12), uzatma/gecikme/erken bitiş ve 150m yakınlık', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const { agent: elif } = await loginAs('ayse@gezirota.local', demoPass);

    const { tripId } = await createPlannedIstanbulTrip(elif, {
      startDate: '2026-12-13',
      endDate: '2026-12-14',
      venueLimit: 4,
    });

    // Gezi gününe geçiş -> Devam Ediyor
    setClock('2026-12-13T09:00:00+03:00');
    await processAutomaticTripTransitions();
    await loginAs('ayse@gezirota.local', demoPass);
    const { agent: elifToday } = await loginAs('ayse@gezirota.local', demoPass);

    const todayRes = await elifToday.get(`/api/trips/${tripId}/today`);
    assert.equal(todayRes.status, 200);
    assert.equal(todayRes.body.tripId, tripId);
    const visits = todayRes.body.events.filter((e) => e.eventType === 'visit');
    assert.ok(visits.length >= 2, 'En az 2 ziyaret beklenir');

    const v1 = visits[0];
    const v2 = visits[1];

    // FR-35: Konum paylaşımı açıkken ilk beklenen mekana <=150m mesafede varış sorusu
    const venueCoordRes = await query('SELECT latitude, longitude FROM venues WHERE id = $1', [v1.venueId]);
    const v1Lat = Number(venueCoordRes.rows[0].latitude);
    const v1Lng = Number(venueCoordRes.rows[0].longitude);

    await elifToday.put(`/api/trips/${tripId}/locations`).send({
      isSharing: true,
      latitude: v1Lat,
      longitude: v1Lng,
    });
    const proxNear = await elifToday
      .post(`/api/trips/${tripId}/proximity-check`)
      .send({ latitude: v1Lat + 0.0005, longitude: v1Lng });
    assert.equal(proxNear.status, 200);
    assert.equal(proxNear.body.askArrival, true);
    assert.equal(proxNear.body.eventId, v1.id);

    const proxFar = await elifToday
      .post(`/api/trips/${tripId}/proximity-check`)
      .send({ latitude: v1Lat + 0.01, longitude: v1Lng });
    assert.equal(proxFar.status, 200);
    assert.equal(proxFar.body.askArrival, false);

    // RR-12: İdempotency key ile check_in ve tekrar gönderimde ikinci kez işlenmemesi
    const ci1 = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: v1.id,
      idempotencyKey: 'ci-v1-key',
    });
    assert.equal(ci1.status, 200);
    assert.equal(ci1.body.checkedInEvent.id, v1.id);

    const ci1Dup = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: v1.id,
      idempotencyKey: 'ci-v1-key',
    });
    assert.equal(ci1Dup.status, 200);
    assert.equal(ci1Dup.body.idempotentReplay, true);

    // RR-18: 5 dk içinde aynı gün geri alma -> tekrar pending'e döner; 5 dk 01 sn sonra geri alınamaz
    const undoOk = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'undo',
    });
    assert.equal(undoOk.status, 200);
    assert.equal(undoOk.body.checkedInEvent, null);

    // Tekrar check_in (undo sonrası replan yeni event id üretir) ve +5 dk 01 sn ileri al
    const v1AfterUndo = undoOk.body.events.find((e) => e.eventType === 'visit');
    const ci2 = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: v1AfterUndo.id,
      idempotencyKey: 'ci-v1-key-2',
    });
    assert.equal(ci2.status, 200);
    setClock('2026-12-13T09:05:01+03:00');
    const undoExpired = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'undo',
    });
    assert.equal(undoExpired.status, 400);
    assert.equal(undoExpired.body.code, 'UNDO_WINDOW_EXPIRED');

    // FR-32: Süreyi +30 dk uzat -> sonraki mekanlar güncellenir
    const extRes = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'extend',
      eventId: v1AfterUndo.id,
      extraMinutes: 30,
    });
    assert.equal(extRes.status, 200);
    assert.ok(extRes.body.checkedInEvent);
    assert.equal(extRes.body.checkedInEvent.visitMinutes, v1AfterUndo.visitMinutes + 30);

    // FR-34: Erken bitiş (>= 15 dk önce Ayrıldım) -> earlyFinishPrompt ve pull_forward
    setClock('2026-12-13T09:20:00+03:00');
    const coEarly = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_out',
      eventId: extRes.body.checkedInEvent.id,
    });
    assert.equal(coEarly.status, 200);
    assert.ok(coEarly.body.earlyFinishPrompt, 'Erken bitiş bildirimi dönmeli');
    assert.ok(coEarly.body.earlyFinishPrompt.aheadMinutes >= 15);

    const pulled = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'pull_forward',
    });
    assert.equal(pulled.status, 200);

    // RR-04: v2'yi Atla -> kalan ziyaretler yeniden zamanlanır
    const v2BeforeSkip = pulled.body.events.filter((e) => e.eventType === 'visit' && e.visitStatus === 'pending')[0];
    const skipRes = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
      action: 'skip',
      eventId: v2BeforeSkip.id,
    });
    assert.equal(skipRes.status, 200);
    assert.equal(
      skipRes.body.events.find(
        (e) => e.eventType === 'visit' && e.venueId === v2BeforeSkip.venueId,
      ).visitStatus,
      'skipped',
    );

    // FR-33: Çok geç check_out (>=15 dk gecikme) ve çakışmada Yarına taşı (RR-21) / Yine de devam et
    const pendingList = skipRes.body.events.filter((e) => e.eventType === 'visit' && e.visitStatus === 'pending');
    if (pendingList.length >= 2) {
      const currPending = pendingList[0];
      const ciCurr = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
        action: 'check_in',
        eventId: currPending.id,
      });
      assert.equal(ciCurr.status, 200);
      const currCheckedId = ciCurr.body.checkedInEvent?.id || currPending.id;
      // Çok geç çıkış (18:30)
      setClock('2026-12-13T18:30:00+03:00');
      const lateOut = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
        action: 'check_out',
        eventId: currCheckedId,
      });
      assert.equal(lateOut.status, 200);
      assert.ok(lateOut.body.replanSummary, 'Gecikmede replanSummary üretilmeli');

      if (lateOut.body.conflictResolutions.length > 0) {
        const conflict = lateOut.body.conflictResolutions[0];
        if (conflict.canMoveTomorrow) {
          const moved = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
            action: 'replan_resolve',
            eventId: conflict.eventId,
            resolution: 'move_tomorrow',
          });
          assert.equal(moved.status, 200);
          assert.equal(
            moved.body.events.some(
              (e) => e.eventType === 'visit' && e.venueId === conflict.venueId,
            ),
            false,
          );
        } else {
          const cont = await elifToday.post(`/api/trips/${tripId}/tracking`).send({
            action: 'replan_resolve',
            eventId: conflict.eventId,
            resolution: 'continue_anyway',
          });
          assert.equal(cont.status, 200);
          assert.equal(
            cont.body.events.find(
              (e) => e.eventType === 'visit' && e.venueId === conflict.venueId,
            ).mayMiss,
            true,
          );
        }
      }
    }
  });

  it('M7 & Harita (FR-27, FR-36–FR-45, NFR-19, NFR-15, RR-09, RR-17): Görünürlük, Keşfet, Önizleme beyaz liste, atomik katılım, 24sa bekleme, konum/sohbet/buluşma/harita ve öneri', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const { agent: elif } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: can, user: canUser } = await loginAs('mehmet@gezirota.local', demoPass);
    const { agent: zeynep } = await loginAs('zeynep@gezirota.local', demoPass);

    const { tripId, venues } = await createPlannedIstanbulTrip(elif, {
      startDate: '2026-12-13',
      endDate: '2026-12-14',
      transportMode: 'walking',
      venueLimit: 3,
    });

    // FR-36: Görünürlüğü link ve sonra public yap, eski paylaşım kodunu geçersiz kıl
    const vis1 = await elif.patch(`/api/trips/${tripId}/visibility`).send({
      visibility: 'link',
    });
    assert.equal(vis1.status, 200);
    const oldCode = vis1.body.shareCode;
    assert.ok(oldCode && oldCode.length >= 22);

    const vis2 = await elif.patch(`/api/trips/${tripId}/visibility`).send({
      visibility: 'public',
      regenerateCode: true,
    });
    assert.equal(vis2.status, 200);
    const newCode = vis2.body.shareCode;
    assert.notEqual(newCode, oldCode);

    const oldPreview = await can.get(`/api/trips/preview/code/${oldCode}`);
    assert.equal(oldPreview.status, 404);
    assert.match(oldPreview.body.error, /artık geçerli değil/i);

    // FR-37: Keşfet listesinde görünmeli, ancak sahip (elif) kendi gezisini keşfette görmemeli
    const discoverCan = await can.get('/api/discover?city=%C4%B0stanbul');
    assert.equal(discoverCan.status, 200);
    assert.ok(discoverCan.body.trips.some((t) => t.tripId === tripId));

    const discoverElif = await elif.get('/api/discover?city=%C4%B0stanbul');
    assert.equal(discoverElif.status, 200);
    assert.equal(discoverElif.body.trips.some((t) => t.tripId === tripId), false);

    // NFR-19: Gezi önizlemesinde görünmeyen gizli alanlar ASLA dönmemeli
    const prevRes = await can.get(`/api/trips/${tripId}/preview`);
    assert.equal(prevRes.status, 200);
    const allowedKeys = new Set([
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
    for (const k of Object.keys(prevRes.body)) {
      assert.ok(allowedKeys.has(k), `NFR-19 ihlali - izin verilmeyen alan: ${k}`);
    }
    const serializedPrev = JSON.stringify(prevRes.body);
    assert.equal(serializedPrev.includes('dailyStartTime'), false);
    assert.equal(serializedPrev.includes('budgetTl'), false);
    assert.equal(serializedPrev.includes('ticketPrice'), false);
    assert.equal(serializedPrev.includes('totalCost'), false);
    assert.equal(serializedPrev.includes('messages'), false);
    assert.equal(serializedPrev.includes('locations'), false);

    // FR-39 & RR-09: Can istek atar -> Elif reddeder -> 24 saat bekleme kuralı
    const reqCan1 = await can.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: true,
      note: 'Ben de katılmak istiyorum.',
    });
    assert.equal(reqCan1.status, 201);

    const rejCan = await elif
      .post(`/api/trips/${tripId}/join-requests/${reqCan1.body.request.id}/decision`)
      .send({ decision: 'reject', rejectionReason: 'Kontenjan kontrolü' });
    assert.equal(rejCan.status, 200);

    const reqCanCooldown = await can.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: true,
    });
    assert.equal(reqCanCooldown.status, 400);
    assert.equal(reqCanCooldown.body.code, 'REAPPLY_COOLDOWN');

    // 24 saat + 1 sn sonra Can tekrar istek atabilir
    setClock('2026-12-13T10:00:05+03:00');
    // Ama önce trip henüz planned kalsın diye 12-13 gezisini 12-14'e değil saat kaydırmadan DB veya yeni gezi?
    // Bekle: 13 Aralık startDate olunca saat 10:00'da oturum dolmuştur (24h+5s) ve processAutomaticTripTransitions çağrılmazsa planned kalır; sadece re-login gerekir:
    const { agent: canRelog } = await loginAs('mehmet@gezirota.local', demoPass);
    const { agent: elifRelog } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: zeynepRelog } = await loginAs('zeynep@gezirota.local', demoPass);

    const reqCan2 = await canRelog.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: true,
      note: 'Tekrar istek',
    });
    assert.equal(reqCan2.status, 201);

    const reqZeynep = await zeynepRelog.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: false,
      note: 'Zeynep istek',
    });
    assert.equal(reqZeynep.status, 201);

    // NFR-15: 4 misafir + 1 sahip = 5 kişi var iken aynı anda Can ve Zeynep onaylanırsa biri 200 diğeri 409 "Gezi dolu." almalı
    for (let g = 1; g <= 4; g += 1) {
      await query(
        `INSERT INTO trip_people (trip_id, user_id, label, role, age_group, is_student)
         VALUES ($1, NULL, $2, 'guest', '18-64', FALSE)`,
        [tripId, `Kişi ${g + 1}`],
      );
    }

    const [d1, d2] = await Promise.all([
      elifRelog
        .post(`/api/trips/${tripId}/join-requests/${reqCan2.body.request.id}/decision`)
        .send({ decision: 'accept' }),
      elifRelog
        .post(`/api/trips/${tripId}/join-requests/${reqZeynep.body.request.id}/decision`)
        .send({ decision: 'accept' }),
    ]);
    const statuses = [d1.status, d2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    // Temizlik: misafirleri çıkarıp Zeynep'i de üye yapalım ya da kabul edilen üyeyi test edelim
    // Eğer d2 409 aldıysa Can kabul edilmiştir:
    const acceptedAgent = d1.status === 200 ? canRelog : zeynepRelog;
    const acceptedUserId = d1.status === 200 ? canUser.id : (await zeynepRelog.get('/api/auth/me')).body.user.id;

    // FR-45: Üye plana mekan önerir, en fazla 3 bekleyen öneri sınırı çalışır
    const istanbulAll = (await elifRelog.get('/api/venues?city=%C4%B0stanbul')).body.venues;
    const extraVenues = istanbulAll.filter((v) => !venues.some((used) => used.id === v.id)).slice(0, 4);
    assert.equal(extraVenues.length, 4);

    for (let s = 0; s < 3; s += 1) {
      const sugRes = await acceptedAgent
        .post(`/api/trips/${tripId}/suggestions`)
        .send({ venueId: extraVenues[s].id });
      assert.equal(sugRes.status, 201);
    }
    const sug4 = await acceptedAgent
      .post(`/api/trips/${tripId}/suggestions`)
      .send({ venueId: extraVenues[3].id });
    assert.equal(sug4.status, 400);
    assert.equal(sug4.body.code, 'MAX_PENDING_SUGGESTIONS');

    // Devam Ediyor durumuna geçirip M4 Harita + M7 Konum/Sohbet/Buluşma + Socket.IO test et
    await processAutomaticTripTransitions();

    // FR-27: Harita + ORS Directions önbellekleme (ikinci çağrıda DB cache kullanılmalı)
    let dirCalls = 0;
    setOrsDirectionsMock(async () => {
      dirCalls += 1;
      return {
        durationSeconds: 320,
        distanceMeters: 420,
        coordinates: [
          [41.0086, 28.9802],
          [41.01, 28.982],
        ],
      };
    });
    const map1 = await elifRelog.get(`/api/trips/${tripId}/map?dayIndex=1`);
    assert.equal(map1.status, 200);
    assert.ok(map1.body.markers.length >= 1);
    const prevCalls = dirCalls;
    const map2 = await elifRelog.get(`/api/trips/${tripId}/map?dayIndex=1`);
    assert.equal(map2.status, 200);
    assert.equal(dirCalls, prevCalls, 'route_geometries önbelleğinden gelmeli');

    // FR-44: Buluşma noktası ve 5sn zaman aşımı mesajı
    const mpRes = await elifRelog.put(`/api/trips/${tripId}/meeting-point`).send({
      latitude: 41.0086,
      longitude: 28.9802,
      meetingTime: '14:30',
      note: 'Ana kapı önü',
    });
    assert.equal(mpRes.status, 200);

    await elifRelog.put(`/api/trips/${tripId}/locations`).send({
      isSharing: true,
      latitude: 41.01,
      longitude: 28.982,
    });
    const etaOk = await elifRelog.get(`/api/trips/${tripId}/meeting-point/eta`);
    assert.equal(etaOk.status, 200);
    assert.equal(etaOk.body.available, true);
    assert.equal(etaOk.body.durationMinutes, 6);

    setOrsDirectionsMock(async () => {
      throw new Error('AbortError: 5000ms timeout');
    });
    const etaFail = await elifRelog.get(`/api/trips/${tripId}/meeting-point/eta`);
    assert.equal(etaFail.status, 200);
    assert.equal(etaFail.body.available, false);
    assert.equal(etaFail.body.reason, 'Şu an hesaplanamıyor, birazdan tekrar denenecek.');
    resetOrsDirectionsMock();

    // FR-42 / RR-17: Konum paylaşımı kapatılınca anında gizlenir, 5 dk sonra kalıcı silinir
    await elifRelog.put(`/api/trips/${tripId}/locations`).send({ isSharing: false });
    const locsAfterHide = await acceptedAgent.get(`/api/trips/${tripId}/locations`);
    assert.equal(locsAfterHide.status, 200);
    assert.equal(locsAfterHide.body.locations.length, 0);

    setClock('2026-12-13T10:06:00+03:00');
    await purgeHiddenLocations();
    const remainRows = await query('SELECT 1 FROM trip_locations WHERE trip_id = $1', [tripId]);
    assert.equal(remainRows.rowCount, 0);

    // Re-login after clock move just in case, then FR-43 Sohbet + Socket.IO
    const { agent: elifSock } = await loginAs('ayse@gezirota.local', demoPass);
    const msgBad = await elifSock.post(`/api/trips/${tripId}/chat`).send({ body: '  ' });
    assert.equal(msgBad.status, 400);

    const rawScript = '<script>alert(1)</script> Selam!';
    const msgOk = await elifSock.post(`/api/trips/${tripId}/chat`).send({ body: rawScript });
    assert.equal(msgOk.status, 201);
    assert.equal(msgOk.body.message.body, rawScript);

    // Socket.IO gerçek zamanlı oda katılma & chat yayını testi
    const httpServer = http.createServer(app);
    initSocketServer(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = httpServer.address().port;

    const loginCookieRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ayse@gezirota.local', password: demoPass });
    const cookieHeader = loginCookieRes.headers['set-cookie'][0].split(';')[0];

    const outsiderLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'yonetici@gezirota.local', password: process.env.SEED_ADMIN_PASSWORD });
    const outsiderCookie = outsiderLogin.headers['set-cookie'][0].split(';')[0];

    const clientMember = ioClient(`http://127.0.0.1:${port}`, {
      extraHeaders: { Cookie: cookieHeader },
      transports: ['websocket'],
    });
    const clientAdmin = ioClient(`http://127.0.0.1:${port}`, {
      extraHeaders: { Cookie: outsiderCookie },
      transports: ['websocket'],
    });

    try {
      await Promise.all([
        new Promise((res) => clientMember.on('connect', res)),
        new Promise((res) => clientAdmin.on('connect', res)),
      ]);

      const joinOk = await new Promise((res) =>
        clientMember.emit('trip:join', tripId, res),
      );
      assert.equal(joinOk.ok, true);

      const joinDenied = await new Promise((res) =>
        clientAdmin.emit('trip:join', tripId, res),
      );
      assert.equal(joinDenied.ok, false);

      const msgPromise = new Promise((res) => {
        clientMember.once('chat:message', res);
      });
      await elifSock.post(`/api/trips/${tripId}/chat`).send({ body: 'Socket testi' });
      const received = await msgPromise;
      assert.equal(received.body, 'Socket testi');
    } finally {
      clientMember.disconnect();
      clientAdmin.disconnect();
      await closeSocketServer();
      await new Promise((res) => httpServer.close(res));
    }

    // Üye çıkarma -> RR-09 24 saat bekleme kuralı
    const remRes = await elifSock.delete(`/api/trips/${tripId}/members/${acceptedUserId}`);
    assert.equal(remRes.status, 200);
    await query("UPDATE trips SET status = 'planned' WHERE id = $1", [tripId]);
    const removedReq = await acceptedAgent.post(`/api/trips/${tripId}/join-requests`).send({
      ageGroup: '18-64',
      isStudent: false,
    });
    assert.equal(removedReq.status, 400);
    assert.equal(removedReq.body.code, 'REAPPLY_COOLDOWN');
  });

  it('M8 (FR-46–FR-49): Gezi özeti, ziyaret edilmiş mekana puan/yorum, yönetici yorum gizleme ve PDF indirme', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const adminPass = process.env.SEED_ADMIN_PASSWORD;
    const { agent: elif } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: admin } = await loginAs('yonetici@gezirota.local', adminPass);

    const { tripId } = await createPlannedIstanbulTrip(elif, {
      startDate: '2026-12-13',
      endDate: '2026-12-13',
      venueLimit: 3,
    });

    setClock('2026-12-13T09:00:00+03:00');
    await processAutomaticTripTransitions();
    const { agent: elifLive } = await loginAs('ayse@gezirota.local', demoPass);

    const todayRes = await elifLive.get(`/api/trips/${tripId}/today`);
    const visits = todayRes.body.events.filter((e) => e.eventType === 'visit');
    assert.ok(visits.length >= 2);
    const visitedEvent = visits[0];
    const skippedEvent = visits[1];

    // 1. mekanı ziyaret et, 2. mekanı atla
    await elifLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_in',
      eventId: visitedEvent.id,
    });
    setClock('2026-12-13T10:00:00+03:00');
    await elifLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'check_out',
      eventId: visitedEvent.id,
    });
    await elifLive.post(`/api/trips/${tripId}/tracking`).send({
      action: 'skip',
      eventId: skippedEvent.id,
    });

    // Geziyi tamamla (FR-23)
    const finRes = await elifLive.post(`/api/trips/${tripId}/finish`).send({});
    assert.equal(finRes.status, 200);
    assert.equal(finRes.body.trip.status, 'completed');

    // Sohbet artık salt okunur (FR-43.3)
    const chatAfterComplete = await elifLive
      .post(`/api/trips/${tripId}/chat`)
      .send({ body: 'Tamamlandıktan sonra' });
    assert.equal(chatAfterComplete.status, 400);
    assert.equal(chatAfterComplete.body.code, 'CHAT_READ_ONLY');

    // FR-46: Gezi özeti (yalnız ziyaret edilenlerin harcaması hesaplanır)
    const sumRes = await elifLive.get(`/api/trips/${tripId}/summary`);
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.body.totals.visitedCount, 1);
    assert.ok(sumRes.body.totals.skippedCount >= 1);

    // FR-49: Bonus PDF indirme
    const pdfRes = await elifLive
      .get(`/api/trips/${tripId}/summary/pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers['content-type'], /application\/pdf/);
    assert.match(pdfRes.headers['content-disposition'], /\.pdf/);
    assert.equal(pdfRes.body.subarray(0, 8).toString('utf8'), '%PDF-1.4');

    // FR-47: Atlanan mekana yorum yapılamaz; ziyaret edilene yapılabilir
    const revSkip = await elifLive.post(`/api/trips/${tripId}/reviews`).send({
      venueId: skippedEvent.venueId,
      rating: 4,
      comment: 'Ziyaret etmedim ama yazmayı deniyorum.',
    });
    assert.equal(revSkip.status, 400);

    const revOk = await elifLive.post(`/api/trips/${tripId}/reviews`).send({
      venueId: visitedEvent.venueId,
      rating: 5,
      comment: 'Harika bir deneyimdi, kesinlikle tavsiye ederim.',
    });
    assert.equal(revOk.status, 201);
    const reviewId = revOk.body.review.id;

    // FR-48: Yönetici yorumu gizler -> mekan ortalamasından düşer, yazar "Yönetici tarafından gizlendi" görür
    const { agent: adminFresh } = await loginAs('yonetici@gezirota.local', adminPass);
    const hideRes = await adminFresh.patch(`/api/admin/reviews/${reviewId}`).send({ isHidden: true });
    assert.equal(hideRes.status, 200);
    assert.equal(hideRes.body.review.isHidden, true);

    const sumHidden = await elifLive.get(`/api/trips/${tripId}/summary`);
    const vItem = sumHidden.body.visits.find((v) => v.venueId === visitedEvent.venueId);
    assert.equal(vItem.myReview.isHidden, true);

    const venueDetail = await elifLive.get(`/api/venues/${visitedEvent.venueId}`);
    assert.equal(venueDetail.status, 200);
    assert.equal(
      venueDetail.body.reviews.some((r) => Number(r.id) === reviewId),
      false,
    );

    // Kendi yorumunu silme
    const delRev = await elifLive.delete(`/api/reviews/${reviewId}`);
    assert.equal(delRev.status, 200);
  });
});
