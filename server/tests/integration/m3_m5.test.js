import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { createApp } from '../../src/app.js';
import { getPool, closePool, query } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { runSeed } from '../../src/db/seed.js';
import { resetClock, setClock } from '../../src/utils/clock.js';
import { processAutomaticTripTransitions } from '../../src/services/tripService.js';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

describe('M3 Gezi Planlama/Otomatik Rota & M5 Bütçe Entegrasyon Testleri', { skip: !hasDb }, () => {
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
    setClock('2026-12-12T12:00:00+03:00');
    await query(
      `TRUNCATE TABLE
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

  it('FR-12, FR-13, FR-14, FR-15: Gezi oluşturma, 10 aktif gezi sınırı, Ben seçeyim, Bana öner (%60/tükenme) ve deterministik rota', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const { agent: zeynep } = await loginAs('zeynep@gezirota.local', demoPass);

    // Zeynep'in 1 adet completed gezisi var (aktif=0). 10 adet aktif gezi oluşturabilmeli, 11. reddedilmeli (BR-19)
    for (let i = 1; i <= 10; i += 1) {
      const r = await zeynep.post('/api/trips').send({
        name: `Aktif Gezi ${i}`,
        city: 'Antalya',
        startDate: '2027-06-05',
        endDate: '2027-06-05',
        dailyStartTime: '09:00',
        dailyEndTime: '20:00',
        transportMode: 'walking',
        ownerAgeGroup: '18-64',
      });
      assert.equal(r.status, 201);
    }
    const eleventh = await zeynep.post('/api/trips').send({
      name: 'Onbirinci Gezi',
      city: 'Antalya',
      startDate: '2027-06-05',
      endDate: '2027-06-05',
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
    });
    assert.equal(eleventh.status, 400);
    assert.equal(eleventh.body.error, 'En fazla 10 aktif geziniz olabilir.');

    // Mehmet ile 3 günlük Antalya gezisi + hesapsız kişi + bütçe oluştur
    const { agent: mehmet } = await loginAs('mehmet@gezirota.local', demoPass);
    const created = await mehmet.post('/api/trips').send({
      name: 'Antalya Aile Gezisi',
      city: 'Antalya',
      startDate: '2027-06-05',
      endDate: '2027-06-07',
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
      ownerIsStudent: true,
      guests: [{ label: 'Çocuk', ageGroup: '0-6', isStudent: false }],
      budgetTl: 200,
    });
    assert.equal(created.status, 201);
    const tripId = created.body.trip.id;

    // 7 kişi (1 sahip + 6 hesapsız) sınırı reddi (BR-13)
    const tooManyPeople = await mehmet.post('/api/trips').send({
      name: 'Kalabalık Gezi',
      city: 'Antalya',
      startDate: '2027-06-05',
      endDate: '2027-06-05',
      ownerAgeGroup: '18-64',
      guests: Array.from({ length: 6 }, (_, i) => ({ label: `Kişi ${i}`, ageGroup: '18-64' })),
    });
    assert.equal(tooManyPeople.status, 400);

    // Kış tarihli bir gezi oluştur -> Konyaaltı Plajı mevsim dışı hatası (FR-13.5)
    const winterTrip = await mehmet.post('/api/trips').send({
      name: 'Kış Antalya',
      city: 'Antalya',
      startDate: '2027-01-10',
      endDate: '2027-01-10',
      ownerAgeGroup: '18-64',
    });
    const antalyaVenuesRes = await mehmet.get('/api/venues?city=Antalya');
    const konyaalti = antalyaVenuesRes.body.venues.find((v) => v.name === 'Konyaaltı Plajı');
    const seasonFail = await mehmet
      .post(`/api/trips/${winterTrip.body.trip.id}/list`)
      .send({ venueId: konyaalti.id });
    assert.equal(seasonFail.status, 400);
    assert.ok(seasonFail.body.error.includes('01.05–31.10'));

    // Liste boşken "Rotayı oluştur" -> "Önce mekan seçin." (RR-13)
    const emptyRoute = await mehmet.post(`/api/trips/${tripId}/route`).send({});
    assert.equal(emptyRoute.status, 400);
    assert.equal(emptyRoute.body.error, 'Önce mekan seçin.');

    // "Bana öner" (RR-20: adaylar tükenene veya %60 dolana kadar ekler)
    const suggested = await mehmet
      .post(`/api/trips/${tripId}/suggest`)
      .send({ categories: ['Tarihi yer', 'Müze'] });
    assert.equal(suggested.status, 200);
    assert.ok(suggested.body.suggestedAddedCount >= 5);

    // Otomatik rota oluştur (FR-15)
    const routed = await mehmet.post(`/api/trips/${tripId}/route`).send({});
    assert.equal(routed.status, 200);
    assert.ok(routed.body.summary.totalVisits >= 5);

    // İkinci kez çağrıda confirmOverwrite onayı istemeli
    const confirmNeeded = await mehmet.post(`/api/trips/${tripId}/route`).send({});
    assert.equal(confirmNeeded.status, 200);
    assert.equal(confirmNeeded.body.requiresConfirmation, true);
  });

  it('FR-17, FR-18, FR-19, FR-20, FR-21, FR-23, FR-30, RR-05, RR-11, RR-16: Düzenleme, çözüm, onay, düzenlemeye açma, iptal ve otomatik geçişler', async () => {
    const demoPass = process.env.SEED_DEMO_PASSWORD;
    const { agent: ayse, user: ayseUser } = await loginAs('ayse@gezirota.local', demoPass);
    const { agent: mehmet, user: mehmetUser } = await loginAs('mehmet@gezirota.local', demoPass);

    // Kapadokya gezisi oluştur (09:00-20:00)
    const created = await ayse.post('/api/trips').send({
      name: 'Kapadokya Balon Planı',
      city: 'Nevşehir (Kapadokya)',
      startDate: '2027-06-05',
      endDate: '2027-06-06',
      dailyStartTime: '09:00',
      dailyEndTime: '20:00',
      transportMode: 'walking',
      ownerAgeGroup: '18-64',
      ownerIsStudent: true,
      budgetTl: 100,
    });
    assert.equal(created.status, 201);
    const tripId = created.body.trip.id;

    // Mehmet'i üye olarak ekle (yetki ve gizlilik testi için)
    await query(
      `INSERT INTO trip_people (trip_id, user_id, age_group, is_student, role)
       VALUES ($1, $2, '18-64', FALSE, 'member')`,
      [tripId, mehmetUser.id],
    );

    const kapVenues = (await ayse.get('/api/venues?city=Nevşehir (Kapadokya)')).body.venues;
    const balon = kapVenues.find((v) => v.name === 'Kapadokya balon turu');
    const goreme = kapVenues.find((v) => v.name === 'Göreme Açık Hava Müzesi');
    const uchisar = kapVenues.find((v) => v.name === 'Uçhisar Kalesi');

    await ayse.post(`/api/trips/${tripId}/list`).send({ venueId: goreme.id });
    await ayse.post(`/api/trips/${tripId}/list`).send({ venueId: uchisar.id });
    await ayse.post(`/api/trips/${tripId}/list`).send({ venueId: balon.id });

    // Otomatik rota oluştur -> Balon özel saati 05:00-08:00 olduğu için yerleştirilemez!
    const routed = await ayse.post(`/api/trips/${tripId}/route`).send({});
    assert.equal(routed.body.unplacedItems.length, 1);
    assert.equal(routed.body.unplacedItems[0].venue.name, 'Kapadokya balon turu');

    // RR-05 / FR-17 h: Sadece 1. günün zaman aralığını 05:00-19:00 yap (2. gün 09:00-20:00 kalır)
    const winEdit = await ayse.post(`/api/trips/${tripId}/plan/edit`).send({
      type: 'set_day_window',
      dayIndex: 1,
      startTime: '05:00',
      endTime: '19:00',
    });
    assert.equal(winEdit.status, 200);
    assert.equal(winEdit.body.days[0].startTime, '05:00');
    assert.equal(winEdit.body.days[1].startTime, '09:00');

    // Rotayı yeniden oluştur -> artık Balon 1. güne yerleşebilir!
    const rerouted = await ayse.post(`/api/trips/${tripId}/route`).send({ confirmOverwrite: true });
    assert.equal(rerouted.body.unplacedItems.length, 0);
    assert.equal(rerouted.body.days[0].isValid, true);

    // M5 FR-30.4 / AC-08.6: Üye (Mehmet) planı görürken kendi payını görür ama Ayşe'nin payı ve bütçe gizlidir; düzenleme yapamaz (403)
    const memberView = await mehmet.get(`/api/trips/${tripId}/plan`);
    assert.equal(memberView.status, 200);
    assert.equal(memberView.body.summary.budget.personShares, null);
    assert.equal(memberView.body.summary.budget.budgetTl, null);
    assert.ok(memberView.body.summary.budget.myShareTl > 0);
    assert.equal(
      (await mehmet.post(`/api/trips/${tripId}/approve`).send({})).status,
      403,
    );

    // Sahip bütçe uyarısı görür (balon 4500 TL > 100 TL bütçe) ama onayı engellemez!
    const ownerView = await ayse.get(`/api/trips/${tripId}/plan`);
    assert.ok(ownerView.body.summary.budget.budgetWarning);

    // FR-17 f & FR-12.8: Tek geçişin türünü "driving" yap, sonra gezi genel türünü "cycling" yap -> override korunur
    const transitionEv = ownerView.body.days[0].events.find((e) => e.eventType === 'transition');
    if (transitionEv) {
      await ayse.post(`/api/trips/${tripId}/plan/edit`).send({
        type: 'set_transition_mode',
        dayIndex: 1,
        toVenueId: transitionEv.venueId,
        transportMode: 'driving',
      });
      const updatedTrip = await ayse.patch(`/api/trips/${tripId}`).send({
        name: 'Kapadokya Balon Planı',
        startDate: '2027-06-05',
        endDate: '2027-06-06',
        dailyStartTime: '09:00',
        dailyEndTime: '20:00',
        transportMode: 'cycling',
        ownerAgeGroup: '18-64',
        ownerIsStudent: true,
      });
      assert.equal(updatedTrip.status, 200);
      const preserved = updatedTrip.body.days[0].events.find(
        (e) => e.eventType === 'transition' && e.venueId === transitionEv.venueId,
      );
      assert.equal(preserved.transportMode, 'driving');
    }

    // FR-19: Onayla -> Planlandı
    const approved = await ayse.post(`/api/trips/${tripId}/approve`).send({ confirmUnplaced: true });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.trip.status, 'planned');

    // Planlandı iken düzenleme engellenir -> önce FR-20 Düzenlemeye aç (T3)
    const editBlocked = await ayse.post(`/api/trips/${tripId}/plan/edit`).send({
      type: 'set_lunch',
      dayIndex: 1,
      enabled: false,
    });
    assert.equal(editBlocked.status, 400);

    const reopened = await ayse.post(`/api/trips/${tripId}/reopen`).send({});
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.trip.status, 'draft');

    // Tekrar onayla, sonra FR-23 zamanlayıcıyı test et (T4: başlangıç günü 00:00 -> Devam Ediyor, T5: bitiş ertesi 00:00 -> Tamamlandı)
    await ayse.post(`/api/trips/${tripId}/approve`).send({ confirmUnplaced: true });

    setClock('2027-06-05T00:01:00+03:00');
    await processAutomaticTripTransitions();
    const { agent: ayseJune5 } = await loginAs('ayse@gezirota.local', demoPass);
    const startedPlan = await ayseJune5.get(`/api/trips/${tripId}/plan`);
    assert.equal(startedPlan.status, 200);
    assert.equal(startedPlan.body.trip.status, 'in_progress');

    // FR-21.4: Devam Ediyor gezi iptal edilemez
    const cancelRejected = await ayseJune5.post(`/api/trips/${tripId}/cancel`).send({});
    assert.equal(cancelRejected.status, 400);

    // RR-11: Devam Ediyor gezide 2. güne uzun ziyaret koyup günü Uygun değil yapmak işlemi engellemez ve durum değişmez
    const d2VisitCount = startedPlan.body.days[1].visitCount;
    if (d2VisitCount > 0) {
      const longEdit = await ayseJune5.post(`/api/trips/${tripId}/plan/edit`).send({
        type: 'set_duration',
        dayIndex: 2,
        visitIndex: 0,
        durationMinutes: 480,
      });
      assert.equal(longEdit.status, 200);
      assert.equal(longEdit.body.trip.status, 'in_progress');
    }

    // T5: Bitiş gününün ertesi günü 00:00 -> Tamamlandı
    setClock('2027-06-07T00:01:00+03:00');
    await processAutomaticTripTransitions();
    const { agent: ayseJune7 } = await loginAs('ayse@gezirota.local', demoPass);
    const completedPlan = await ayseJune7.get(`/api/trips/${tripId}/plan`);
    assert.equal(completedPlan.status, 200);
    assert.equal(completedPlan.body.trip.status, 'completed');

    // RR-16: Başlangıç günü aynı gün olan Taslak gezi onaylandığında doğrudan Devam Ediyor olur (T4)
    setClock('2026-12-12T12:00:00+03:00');
    const { agent: ayseDec12 } = await loginAs('ayse@gezirota.local', demoPass);
    const sameDayTrip = await ayseDec12.post('/api/trips').send({
      name: 'Bugün Başlayan Gezi',
      city: 'Antalya',
      startDate: '2026-12-12',
      endDate: '2026-12-12',
      ownerAgeGroup: '18-64',
    });
    const antalyaKaleici = (await ayseDec12.get('/api/venues?city=Antalya')).body.venues.find(
      (v) => v.name === 'Kaleiçi',
    );
    await ayseDec12
      .post(`/api/trips/${sameDayTrip.body.trip.id}/list`)
      .send({ venueId: antalyaKaleici.id });
    await ayseDec12.post(`/api/trips/${sameDayTrip.body.trip.id}/route`).send({});
    const sameDayApproved = await ayseDec12
      .post(`/api/trips/${sameDayTrip.body.trip.id}/approve`)
      .send({});
    assert.equal(sameDayApproved.status, 200);
    assert.equal(sameDayApproved.body.trip.status, 'in_progress');

    // Taslak başlangıç uyarısı + T9 zamanlayıcı otomatik iptali (FR-23)
    const staleDraft = await ayseDec12.post('/api/trips').send({
      name: 'Onaysız Taslak',
      city: 'Antalya',
      startDate: '2026-12-13',
      endDate: '2026-12-13',
      ownerAgeGroup: '18-64',
    });
    setClock('2026-12-13T00:05:00+03:00');
    await processAutomaticTripTransitions();
    const stillDraft = await ayseDec12.get(`/api/trips/${staleDraft.body.trip.id}/plan`);
    assert.equal(stillDraft.body.trip.status, 'draft');

    setClock('2026-12-14T00:05:00+03:00');
    await processAutomaticTripTransitions();
    const { agent: ayseDec14 } = await loginAs('ayse@gezirota.local', demoPass);
    const autoCancelled = await ayseDec14.get(`/api/trips/${staleDraft.body.trip.id}/plan`);
    assert.equal(autoCancelled.body.trip.status, 'cancelled');

    const alerts = await query(
      `SELECT message FROM notifications WHERE user_id = $1 AND type = $2`,
      [ayseUser.id, NOTIFICATION_TYPES.DRAFT_TRIP_DATE_ALERT],
    );
    assert.ok(alerts.rowCount >= 1);

    // FR-22: Gezilerim ekranı Aktif ve Geçmiş sekmeleri
    const myTrips = await ayseDec14.get('/api/trips');
    assert.equal(myTrips.status, 200);
    assert.ok(myTrips.body.past.some((t) => t.id === tripId && t.status === 'completed'));
    assert.ok(myTrips.body.past.some((t) => t.id === staleDraft.body.trip.id && t.status === 'cancelled'));
  });
});
