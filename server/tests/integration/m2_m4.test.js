import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { CITIES, TRANSPORT_MODES } from '@gezirota/shared/businessRules';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { createApp } from '../../src/app.js';
import { getPool, closePool, query } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { runSeed } from '../../src/db/seed.js';
import { advanceClock, resetClock, setClock } from '../../src/utils/clock.js';
import { resetOrsClientMock, setOrsClientMock } from '../../src/services/orsClient.js';
import {
  getTransitionDuration,
  refreshCityMode,
  retryPendingVenues,
} from '../../src/services/transportService.js';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

function makeValidHours(overrides = {}) {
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

describe(
  'M2 Mekan Kataloğu & M4 Ulaşım/Süre Tablosu Entegrasyon Testleri',
  { skip: !hasDb },
  () => {
    let app;

    before(async () => {
      process.env.NODE_ENV = 'test';
      process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'AdminSeed2026';
      process.env.SEED_DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'DemoSeed2026';
      await runMigrations(getPool());
      app = createApp();
    });

    beforeEach(async () => {
      resetClock();
      resetOrsClientMock();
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
    });

    after(async () => {
      resetClock();
      resetOrsClientMock();
      await closePool();
    });

    async function createAdminAndTravelerAgents() {
      const adminHash = await bcrypt.hash('Admin2026', 10);
      await query(
        `INSERT INTO users (full_name, email, password_hash, role) VALUES ($1, $2, $3, 'admin')`,
        ['Sistem Yöneticisi', 'admin@test.com', adminHash],
      );
      const adminAgent = request.agent(app);
      await adminAgent.post('/api/auth/login').send({
        email: 'admin@test.com',
        password: 'Admin2026',
      });

      const travelerAgent = request.agent(app);
      const reg = await travelerAgent.post('/api/auth/register').send({
        fullName: 'Ayşe Yılmaz',
        email: 'ayse@test.com',
        password: 'Gezi2026',
        passwordConfirm: 'Gezi2026',
      });

      return { adminAgent, travelerAgent, travelerId: reg.body.user.id };
    }

    it('FR-11: Tek komutluk seed idempotenttir; 5 şehirde 75 mekan, 1 Yönetici, 3 Gezgin ve 5 gezi durumu oluşturur', async () => {
      const first = await runSeed(getPool());
      assert.equal(first.totalVenues, 75);
      assert.equal(first.venuesInserted, 75);
      assert.equal(first.tripsCreated, 5);

      // İkinci çalıştırmada çoğaltmamalı (idempotent)
      const second = await runSeed(getPool());
      assert.equal(second.totalVenues, 75);
      assert.equal(second.venuesInserted, 0);
      assert.equal(second.tripsCreated, 0);

      // Her şehirde tam 15 mekan
      const perCity = await query('SELECT city, COUNT(*)::int AS cnt FROM venues GROUP BY city');
      assert.equal(perCity.rowCount, 5);
      for (const row of perCity.rows) {
        assert.ok(CITIES.includes(row.city));
        assert.equal(row.cnt, 15);
      }

      // 5 gezi durumunun tamamı mevcut
      const tripStatuses = await query('SELECT DISTINCT status FROM trips');
      const statusSet = new Set(tripStatuses.rows.map((r) => r.status));
      assert.deepEqual(
        [...statusSet].sort(),
        ['cancelled', 'completed', 'draft', 'in_progress', 'planned'],
      );
    });

    it('FR-07 & FR-08: Mekan listeleme, çoklu filtreleme, sıralama ve gizlenmiş yorumların hariç tutulması', async () => {
      await runSeed(getPool());
      const { adminAgent, travelerAgent, travelerId } = await createAdminAndTravelerAgents();

      // Antalya'daki Kaleiçi ve Antalya Müzesi id'lerini bul
      const listRes = await travelerAgent.get('/api/venues?city=Antalya');
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.venues.length, 15);

      const antalyaMuzesi = listRes.body.venues.find((v) => v.name === 'Antalya Müzesi');
      const kaleici = listRes.body.venues.find((v) => v.name === 'Kaleiçi');

      // Gizlenmiş ve görünür yorum ekle: Ayşe 2 puan (gizli), diğer kullanıcı 5 puan (görünür)
      const mehmetRes = await query(`SELECT id FROM users WHERE email = 'mehmet@gezirota.local'`);
      const mehmetId = mehmetRes.rows[0].id;
      await query(
        `INSERT INTO reviews (user_id, venue_id, rating, comment, is_hidden)
         VALUES ($1, $2, 2, 'Gizli yorum metni', TRUE), ($3, $2, 5, 'Harika bir müze deneyimiydi.', FALSE)`,
        [travelerId, antalyaMuzesi.id, mehmetId],
      );

      // Çoklu kategori + ücretli + minRating=4 + arama filtresi
      const filtered = await travelerAgent.get(
        '/api/venues?city=Antalya&categories=Müze,Tarihi yer&priceFilter=paid&minRating=4&search=müze',
      );
      assert.equal(filtered.status, 200);
      assert.equal(filtered.body.venues.length, 1);
      assert.equal(filtered.body.venues[0].name, 'Antalya Müzesi');
      assert.equal(filtered.body.venues[0].ratingAvg, 5); // Gizli 2 puan ortalamaya girmez
      assert.equal(filtered.body.venues[0].reviewCount, 1);

      // Detayda gizli yorum görünmez
      const detail = await travelerAgent.get(`/api/venues/${antalyaMuzesi.id}`);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.reviews.length, 1);
      assert.equal(detail.body.reviews[0].comment, 'Harika bir müze deneyimiydi.');

      // Kaleiçi'ni Pasif yap -> Gezgin göremez, Yönetici "passive" olarak görür (FR-10.3)
      await adminAgent
        .patch(`/api/admin/venues/${kaleici.id}/status`)
        .send({ status: 'passive' });

      const travelerList = await travelerAgent.get('/api/venues?city=Antalya');
      assert.equal(travelerList.body.venues.some((v) => v.id === kaleici.id), false);

      const adminList = await adminAgent.get('/api/venues?city=Antalya');
      assert.equal(adminList.body.venues.some((v) => v.id === kaleici.id), true);

      // Sonuç yoksa zorunlu mesaj (FR-07.5)
      const empty = await travelerAgent.get('/api/venues?city=Antalya&search=olmayanmekanxyz');
      assert.equal(empty.status, 200);
      assert.equal(empty.body.venues.length, 0);
      assert.equal(empty.body.emptyMessage, 'Aramanıza uygun mekan bulunamadı.');
    });

    it('FR-09 & FR-10: Mekan ekleme, Plaj varsayılan mevsim, silme engeli ve FR-09.4 etkilenen gezi bildirimi', async () => {
      const { adminAgent, travelerAgent, travelerId } = await createAdminAndTravelerAgents();

      // Gezgin mekan ekleyemez -> 403
      const forbidden = await travelerAgent.post('/api/admin/venues').send({});
      assert.equal(forbidden.status, 403);

      // Yönetici "Plaj ve koy" mekanı ekler (mevsim boş -> otomatik 01.05–31.10)
      const createdBeach = await adminAgent.post('/api/admin/venues').send({
        name: 'Özel Koy',
        city: 'Antalya',
        category: 'Plaj ve koy',
        latitude: 36.85,
        longitude: 30.65,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 120,
        ticketPriceTl: 0,
      });
      assert.equal(createdBeach.status, 201);
      assert.equal(createdBeach.body.venue.seasonStart, '01.05');
      assert.equal(createdBeach.body.venue.seasonEnd, '31.10');

      // Aynı şehirde aynı ad -> 409
      const dupName = await adminAgent.post('/api/admin/venues').send({
        name: 'özel koy',
        city: 'Antalya',
        category: 'Plaj ve koy',
        latitude: 36.86,
        longitude: 30.66,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 120,
        ticketPriceTl: 0,
      });
      assert.equal(dupName.status, 409);

      // Kullanılmamış mekan kalıcı olarak silinebilir (FR-10.1)
      const unused = await adminAgent.post('/api/admin/venues').send({
        name: 'Silinecek Mekan',
        city: 'Antalya',
        category: 'Doğa',
        latitude: 36.88,
        longitude: 30.71,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 60,
        ticketPriceTl: 0,
      });
      const delOk = await adminAgent.delete(`/api/admin/venues/${unused.body.venue.id}`);
      assert.equal(delOk.status, 200);

      // Bir gezide kullanılan mekan (FR-10.2 & FR-09.4)
      const beachId = createdBeach.body.venue.id;
      const tripRes = await query(
        `INSERT INTO trips (owner_id, name, city, start_date, end_date, status)
         VALUES ($1, 'Yaz Antalya', 'Antalya', '2027-06-14', '2027-06-14', 'planned')
         RETURNING id`,
        [travelerId],
      );
      const tripId = tripRes.rows[0].id;
      await query(
        `INSERT INTO trip_days (trip_id, day_index, trip_date, is_valid)
         VALUES ($1, 1, '2027-06-14', TRUE)`,
        [tripId],
      );
      await query(
        `INSERT INTO plan_events (trip_id, day_index, event_order, event_type, start_time, end_time, venue_id, visit_minutes, visit_status)
         VALUES ($1, 1, 1, 'visit', '10:00', '12:00', $2, 120, 'pending')`,
        [tripId, beachId],
      );

      // Gezide kullanıldığı için silinemez (FR-10.2)
      const delUsed = await adminAgent.delete(`/api/admin/venues/${beachId}`);
      assert.equal(delUsed.status, 409);
      assert.equal(
        delUsed.body.error,
        'Bu mekan gezilerde kullanıldığı için silinemez. Pasif yapabilirsiniz.',
      );

      // Şehir değiştirilemez (FR-09.1)
      const changeCity = await adminAgent.put(`/api/admin/venues/${beachId}`).send({
        name: 'Özel Koy',
        city: 'İzmir',
        category: 'Plaj ve koy',
        latitude: 36.85,
        longitude: 30.65,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 120,
        ticketPriceTl: 0,
      });
      assert.equal(changeCity.status, 400);

      // 2027-06-14 Pazartesi günü mekanı kapalı yap -> gezi günü "Uygun değil" (is_valid=false), durum korunur, sahibine bildirim gider (FR-09.4)
      const upd = await adminAgent.put(`/api/admin/venues/${beachId}`).send({
        name: 'Özel Koy',
        category: 'Plaj ve koy',
        latitude: 36.85,
        longitude: 30.65,
        openingHours: makeValidHours({ mon: { closed: true } }),
        defaultVisitMinutes: 120,
        ticketPriceTl: 0,
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.body.affectedTripsCount, 1);

      const dayRow = await query('SELECT is_valid FROM trip_days WHERE trip_id = $1 AND day_index = 1', [
        tripId,
      ]);
      assert.equal(dayRow.rows[0].is_valid, false);

      const tripRow = await query('SELECT status FROM trips WHERE id = $1', [tripId]);
      assert.equal(tripRow.rows[0].status, 'planned');

      const notifRow = await query('SELECT type, message FROM notifications WHERE user_id = $1', [
        travelerId,
      ]);
      assert.equal(notifRow.rowCount, 1);
      assert.equal(notifRow.rows[0].type, NOTIFICATION_TYPES.VENUE_CHANGE_AFFECTED_PLAN);
    });

    it('FR-24, FR-25, FR-28, FR-29: ORS Matrix kısmi yanıt, saatlik yeniden deneme, 10 dk soğuma, BR-10 toplu taşıma ve hız ayarları', async () => {
      const { adminAgent, travelerAgent } = await createAdminAndTravelerAgents();

      // 2 Antalya mekanı ekle (başta ORS mock hata fırlatsın -> ikisi de pending kalsın)
      setOrsClientMock(async () => {
        throw new Error('ORS erişim zaman aşımı');
      });

      const v1 = await adminAgent.post('/api/admin/venues').send({
        name: 'Kaleiçi Test',
        city: 'Antalya',
        category: 'Tarihi yer',
        latitude: 36.8841,
        longitude: 30.7056,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 90,
        ticketPriceTl: 0,
      });
      const v2 = await adminAgent.post('/api/admin/venues').send({
        name: 'Düden Test',
        city: 'Antalya',
        category: 'Doğa',
        latitude: 36.9635,
        longitude: 30.7267,
        openingHours: makeValidHours(),
        defaultVisitMinutes: 60,
        ticketPriceTl: 0,
      });

      const id1 = v1.body.venue.id;
      const id2 = v2.body.venue.id;
      assert.equal(v2.body.venue.transportDataStatus, 'pending');

      // Yol verisi yokken geçiş hesaplanamaz (FR-25 c / RR-25)
      const noData = await getTransitionDuration({
        fromVenueId: id1,
        toVenueId: id2,
        mode: TRANSPORT_MODES.WALKING,
      });
      assert.equal(noData.available, false);
      assert.equal(noData.reason, 'Yol verisi yok');

      // Saatlik yeniden deneme: kısmi yanıt (sadece driving A->B mevcut, 10.2 km; B->A null) (FR-24.4)
      setOrsClientMock(async ({ mode }) => {
        if (mode === TRANSPORT_MODES.DRIVING) {
          return {
            durations: [
              [0, 721],
              [null, 0],
            ],
            distances: [
              [0, 10200],
              [null, 0],
            ],
          };
        }
        throw new Error('Bu tür şu an yanıt vermiyor');
      });

      await retryPendingVenues();

      // Başarısız çağrıda eski kayıtların korunduğunu ve kısmi kayıtta mekanların ready olduğunu doğrula
      const v1Detail = await travelerAgent.get(`/api/venues/${id1}`);
      assert.equal(v1Detail.body.venue.transportDataStatus, 'ready');

      // Araçla A->B gerçek veri: 721 sn -> 13 dk + 10 dk park = 23 dk (Ek B.3)
      const drivingRes = await travelerAgent.get(
        `/api/transport/transition?fromVenueId=${id1}&toVenueId=${id2}&mode=driving`,
      );
      assert.equal(drivingRes.status, 200);
      assert.equal(drivingRes.body.source, 'real');
      assert.equal(drivingRes.body.durationMinutes, 23);
      assert.equal(drivingRes.body.parkingMinutes, 10);

      // Toplu taşıma A->B (dış servis çağrılmaz, BR-10 Araçla mesafe 10.2 km / 15 km/sa + 10 dk = 51 dk, Ek B.2)
      const transitRes = await travelerAgent.get(
        `/api/transport/transition?fromVenueId=${id1}&toVenueId=${id2}&mode=transit`,
      );
      assert.equal(transitRes.status, 200);
      assert.equal(transitRes.body.source, 'average');
      assert.equal(transitRes.body.isApproximate, true);
      assert.equal(transitRes.body.durationMinutes, 51);

      // Yürüyerek B->A (ters yönden mesafe alır, ortalama değer = ceil(10.2/4.5*60)=136 dk -> BR-08 uzun yürüyüş önerisi!)
      const walkReverse = await travelerAgent.get(
        `/api/transport/transition?fromVenueId=${id2}&toVenueId=${id1}&mode=walking`,
      );
      assert.equal(walkReverse.status, 200);
      assert.equal(walkReverse.body.source, 'average');
      assert.equal(walkReverse.body.durationMinutes, 136);
      assert.ok(walkReverse.body.longWalkSuggestion);

      // FR-29.2: Manuel "Şimdi güncelle" 10 dk soğuma kontrolü
      const manual1 = await adminAgent.post('/api/admin/transport/refresh').send({
        city: 'Antalya',
        mode: 'driving',
      });
      assert.equal(manual1.status, 200);

      // 9 dk sonra erken deneme -> 429
      advanceClock(9 * 60 * 1000);
      const manualEarly = await adminAgent.post('/api/admin/transport/refresh').send({
        city: 'Antalya',
        mode: 'driving',
      });
      assert.equal(manualEarly.status, 429);

      // 1 dk daha (toplam 10 dk) -> başarılı
      advanceClock(60 * 1000);
      const manualOk = await adminAgent.post('/api/admin/transport/refresh').send({
        city: 'Antalya',
        mode: 'driving',
      });
      assert.equal(manualOk.status, 200);

      // FR-29.3: Ortalama hız ayarı güncelleme (Gezgin 403, Yönetici 200/400)
      assert.equal(
        (await travelerAgent.put('/api/admin/transport/speeds/transit').send({ speedKmh: 20, fixedMinutes: 5 })).status,
        403,
      );
      assert.equal(
        (await adminAgent.put('/api/admin/transport/speeds/driving').send({ speedKmh: 30, fixedMinutes: 15 })).status,
        400, // Araç sabit payı 10 dk sabit (RR-24)
      );
      const speedUpd = await adminAgent
        .put('/api/admin/transport/speeds/transit')
        .send({ speedKmh: 20, fixedMinutes: 5 });
      assert.equal(speedUpd.status, 200);
      assert.equal(speedUpd.body.setting.speedKmh, 20);
    });
  },
);
