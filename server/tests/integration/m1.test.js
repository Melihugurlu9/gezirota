import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { SYSTEM_LIMITS } from '@gezirota/shared/businessRules';
import { MESSAGES } from '@gezirota/shared/messages';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { createApp } from '../../src/app.js';
import { getPool, closePool, query } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { advanceClock, resetClock, setClock } from '../../src/utils/clock.js';
import {
  createNotification,
  purgeExpiredNotifications,
} from '../../src/services/notificationService.js';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

describe('M1 Kullanıcı ve Hesap Entegrasyon Testleri (FR-01 – FR-06, NFR-04, NFR-05)', { skip: !hasDb }, () => {
  let app;

  before(async () => {
    process.env.NODE_ENV = 'test';
    await runMigrations(getPool());
    app = createApp();
  });

  beforeEach(async () => {
    resetClock();
    setClock('2026-12-12T12:00:00+03:00');
    await query(
      'TRUNCATE TABLE plan_events, trip_days, trip_list_items, reviews, travel_times, venues, join_requests, trip_people, trips, notifications, sessions, users RESTART IDENTITY CASCADE',
    );
  });

  after(async () => {
    resetClock();
    await closePool();
  });

  it('FR-01: Kayıt olma, büyük/küçük harf duyarsız benzersizlik, bcrypt>=10 ve otomatik oturum (AC-01.1 – AC-01.3)', async () => {
    // Geçersiz şifre reddi (AC-01.3)
    const badPw = await request(app).post('/api/auth/register').send({
      fullName: 'Ayşe Yılmaz',
      email: 'ayse@test.com',
      password: 'gezigezi',
      passwordConfirm: 'gezigezi',
    });
    assert.equal(badPw.status, 400);
    assert.ok(badPw.body.fieldErrors.password);

    // Başarılı kayıt (AC-01.1)
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/register').send({
      fullName: 'Ayşe Yılmaz',
      email: 'ayse@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
      role: 'admin', // Kayıttan Yönetici oluşturulamaz (FR-01.4)
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'traveler');
    assert.equal(res.body.redirectTo, '/gezilerim');

    // Otomatik oturum açık olmalı
    const me = await agent.get('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, 'ayse@test.com');

    // NFR-04: Veritabanında şifre bcrypt (maliyet >= 10) ile saklanır
    const dbUser = await query('SELECT password_hash FROM users WHERE email = $1', ['ayse@test.com']);
    const hash = dbUser.rows[0].password_hash;
    assert.notEqual(hash, 'Gezi2026');
    assert.ok(bcrypt.getRounds(hash) >= 10);

    // Aynı e-posta farklı harfle tekrar kayıt (AC-01.2)
    const dup = await request(app).post('/api/auth/register').send({
      fullName: 'Başka Ayşe',
      email: 'AYSE@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, MESSAGES.EMAIL_ALREADY_EXISTS);
  });

  it('FR-02: Giriş, 24 saat oturum süresi, çıkışta oturum iptali ve paylaşım bağlantısı yönlendirmesi', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({
      fullName: 'Mehmet Kaya',
      email: 'mehmet@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });

    // Çıkış yap (FR-02.3)
    const logoutRes = await agent.post('/api/auth/logout');
    assert.equal(logoutRes.status, 200);

    // Aynı oturumla sonraki istek 401 almalı
    const afterLogout = await agent.get('/api/auth/me');
    assert.equal(afterLogout.status, 401);

    // Paylaşım bağlantısı ile giriş (FR-02.4 / AC-13.4)
    const loginRes = await agent.post('/api/auth/login').send({
      email: 'mehmet@test.com',
      password: 'Gezi2026',
      returnTo: '/paylas/abc12345678901234567890',
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.redirectTo, '/paylas/abc12345678901234567890');

    // 23 saat 59 dakika sonra hâlâ geçerli (sliding session yeniler)
    advanceClock(23 * 60 * 60 * 1000 + 59 * 60 * 1000);
    const stillValid = await agent.get('/api/auth/me');
    assert.equal(stillValid.status, 200);

    // Son işlemden tam 24 saat sonra 401 (FR-02.2)
    advanceClock(SYSTEM_LIMITS.SESSION_IDLE_TIMEOUT_MS);
    const expired = await agent.get('/api/auth/me');
    assert.equal(expired.status, 401);
  });

  it('FR-03 (BR-20): 5 hatalı şifrede 15 dakika kilit, kilitliyken doğru şifre reddi ve süre bitiminde açılma (AC-01.4, AC-01.5)', async () => {
    await request(app).post('/api/auth/register').send({
      fullName: 'Ayşe Yılmaz',
      email: 'ayse@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });

    // Kayıtlı olmayan e-posta ile 6 deneme: genel mesaj döner, kimseyi kilitlemez
    for (let i = 0; i < 6; i++) {
      const r = await request(app).post('/api/auth/login').send({
        email: 'yok@test.com',
        password: 'WrongPassword1',
      });
      assert.equal(r.status, 401);
      assert.equal(r.body.error, MESSAGES.INVALID_CREDENTIALS);
    }

    // 4 hatalı deneme -> 401 genel mesaj
    for (let i = 0; i < 4; i++) {
      const r = await request(app).post('/api/auth/login').send({
        email: 'ayse@test.com',
        password: 'WrongPassword1',
      });
      assert.equal(r.status, 401);
      assert.equal(r.body.error, MESSAGES.INVALID_CREDENTIALS);
    }

    // 5. hatalı deneme -> 423 kilit mesajı (15 dakika)
    const fifth = await request(app).post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'WrongPassword1',
    });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.error, MESSAGES.accountLocked(15));

    // 10 dakika sonra doğru şifre bile reddedilir: Kalan süre 5 dakika (AC-01.4)
    advanceClock(10 * 60 * 1000);
    const duringLock = await request(app).post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Gezi2026',
    });
    assert.equal(duringLock.status, 423);
    assert.equal(duringLock.body.error, MESSAGES.accountLocked(5));

    // 4 dk 59 sn daha ileri (toplam 14 dk 59 sn) -> hâlâ kilitli (1 dakika yukarı yuvarlama)
    advanceClock(4 * 60 * 1000 + 59 * 1000);
    const stillLocked = await request(app).post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Gezi2026',
    });
    assert.equal(stillLocked.status, 423);
    assert.equal(stillLocked.body.error, MESSAGES.accountLocked(1));

    // 1 sn daha (tam 15 dk) -> kilit açılır ve sayaç sıfırlanır (AC-01.5)
    advanceClock(1000);
    const unlocked = await request(app).post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Gezi2026',
    });
    assert.equal(unlocked.status, 200);
  });

  it('FR-05: Profil adı güncelleme, e-posta değiştirme reddi ve şifre değiştirme (AC-01.7, AC-01.8)', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({
      fullName: 'Ayşe Yılmaz',
      email: 'ayse@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });

    // Ad güncelleme
    const upd = await agent.patch('/api/profile').send({ fullName: 'Ayşe Kaya' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.user.fullName, 'Ayşe Kaya');

    // E-posta değiştirilemez
    const emailUpd = await agent.patch('/api/profile').send({
      fullName: 'Ayşe Kaya',
      email: 'yeni@test.com',
    });
    assert.equal(emailUpd.status, 400);

    // Yanlış mevcut şifre (AC-01.8)
    const wrongCurrent = await agent.put('/api/profile/password').send({
      currentPassword: 'WrongPassword1',
      newPassword: 'Rota2027',
      newPasswordConfirm: 'Rota2027',
    });
    assert.equal(wrongCurrent.status, 400);
    assert.equal(wrongCurrent.body.error, MESSAGES.CURRENT_PASSWORD_WRONG);

    // Mevcut şifreyle aynı yeni şifre (AC-01.8)
    const samePw = await agent.put('/api/profile/password').send({
      currentPassword: 'Gezi2026',
      newPassword: 'Gezi2026',
      newPasswordConfirm: 'Gezi2026',
    });
    assert.equal(samePw.status, 400);

    // Başarılı şifre değişikliği (AC-01.7)
    const okPw = await agent.put('/api/profile/password').send({
      currentPassword: 'Gezi2026',
      newPassword: 'Rota2027',
      newPasswordConfirm: 'Rota2027',
    });
    assert.equal(okPw.status, 200);

    await agent.post('/api/auth/logout');

    // Eski şifre reddedilir, yeni şifre kabul edilir
    const oldLogin = await agent.post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Gezi2026',
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await agent.post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Rota2027',
    });
    assert.equal(newLogin.status, 200);
  });

  it('FR-06: Uygulama içi bildirim merkezi, 10 dk tekilleştirme, IDOR 403 ve 30 gün saklama', async () => {
    const agentA = request.agent(app);
    const regA = await agentA.post('/api/auth/register').send({
      fullName: 'Ayşe Yılmaz',
      email: 'ayse@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });
    const userAId = regA.body.user.id;

    const agentB = request.agent(app);
    await agentB.post('/api/auth/register').send({
      fullName: 'Mehmet Kaya',
      email: 'mehmet@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });

    // Bildirim oluştur + 5 dk sonra aynı gezi için PLAN_UPDATED tekilleştirmesi (AC-14.7)
    const n1 = await createNotification({
      userId: userAId,
      type: NOTIFICATION_TYPES.PLAN_UPDATED,
      message: 'Plan güncellendi (1)',
      link: '/gezilerim',
      tripId: 101,
    });
    advanceClock(5 * 60 * 1000);
    await createNotification({
      userId: userAId,
      type: NOTIFICATION_TYPES.PLAN_UPDATED,
      message: 'Plan güncellendi (2)',
      link: '/gezilerim',
      tripId: 101,
    });
    const n2 = await createNotification({
      userId: userAId,
      type: NOTIFICATION_TYPES.JOIN_REQUEST_RECEIVED,
      message: 'Yeni katılma isteği geldi.',
      link: '/gezilerim',
    });

    const list1 = await agentA.get('/api/notifications');
    assert.equal(list1.status, 200);
    assert.equal(list1.body.notifications.length, 2); // Tekilleşmiş
    assert.equal(list1.body.unreadCount, 2);

    // Başka kullanıcı (Mehmet) Ayşe'nin bildirimini okundu yapamaz -> 403 (NFR-05)
    const idor = await agentB.patch(`/api/notifications/${n1.id}/read`);
    assert.equal(idor.status, 403);

    // Ayşe tek bildirimi okundu yapar
    const markOne = await agentA.patch(`/api/notifications/${n2.id}/read`);
    assert.equal(markOne.status, 200);
    assert.equal(markOne.body.unreadCount, 1);

    // Tümünü okundu say
    const markAll = await agentA.patch('/api/notifications/read-all');
    assert.equal(markAll.status, 200);
    assert.equal(markAll.body.unreadCount, 0);

    // 31 gün ileri sar -> 24 saatlik oturum dolduğu için tekrar giriş yap, bildirimler görünmez ve temizlenir (FR-06.4)
    advanceClock(31 * 24 * 60 * 60 * 1000);
    const relogin = await agentA.post('/api/auth/login').send({
      email: 'ayse@test.com',
      password: 'Gezi2026',
    });
    assert.equal(relogin.status, 200);

    const after31Days = await agentA.get('/api/notifications');
    assert.equal(after31Days.status, 200);
    assert.equal(after31Days.body.notifications.length, 0);

    const purged = await purgeExpiredNotifications();
    assert.equal(purged, 2);
  });

  it('FR-04 & NFR-05: Bölüm 2.3 yetki matrisi (oturumsuz 401, yetkisiz 403, IDOR engeli)', async () => {
    // Oturumsuz istekler 401 alır
    assert.equal((await request(app).get('/api/venues')).status, 401);
    assert.equal((await request(app).get('/api/trips')).status, 401);
    assert.equal((await request(app).post('/api/admin/venues')).status, 401);
    assert.equal((await request(app).get('/api/notifications')).status, 401);

    // Kullanıcılar: Sahip, Üye, İlgisiz Gezgin, Yönetici
    const ownerAgent = request.agent(app);
    const ownerRes = await ownerAgent.post('/api/auth/register').send({
      fullName: 'Ayşe Sahip',
      email: 'sahip@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });
    const ownerId = ownerRes.body.user.id;

    const memberAgent = request.agent(app);
    const memberRes = await memberAgent.post('/api/auth/register').send({
      fullName: 'Mehmet Üye',
      email: 'uye@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });
    const memberId = memberRes.body.user.id;

    const unrelatedAgent = request.agent(app);
    await unrelatedAgent.post('/api/auth/register').send({
      fullName: 'Zeynep İlgisiz',
      email: 'zeynep@test.com',
      password: 'Gezi2026',
      passwordConfirm: 'Gezi2026',
    });

    // Yönetici doğrudan DB'den (kayıt ekranından oluşturulamaz)
    const adminHash = await bcrypt.hash('Admin2026', 10);
    await query(
      `INSERT INTO users (full_name, email, password_hash, role) VALUES ($1, $2, $3, 'admin')`,
      ['Sistem Yöneticisi', 'admin@test.com', adminHash],
    );
    const adminAgent = request.agent(app);
    const adminLogin = await adminAgent.post('/api/auth/login').send({
      email: 'admin@test.com',
      password: 'Admin2026',
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.redirectTo, '/yonetim/mekanlar');

    // Test gezisi ve üye kaydı oluştur
    const tripRes = await query(
      `INSERT INTO trips (owner_id, name, city, start_date, end_date, status, visibility)
       VALUES ($1, 'Antalya Gezisi', 'Antalya', '2026-12-20', '2026-12-22', 'planned', 'private')
       RETURNING id`,
      [ownerId],
    );
    const tripId = tripRes.rows[0].id;
    await query(
      `INSERT INTO trip_people (trip_id, user_id, age_group, is_student, role)
       VALUES ($1, $2, '18-64', false, 'owner'), ($1, $3, '18-64', true, 'member')`,
      [tripId, ownerId, memberId],
    );

    // İlgisiz gezgin -> ID değiştirilerek erişim 403 (AC-13.6, AC-15.7)
    assert.equal((await unrelatedAgent.get(`/api/trips/${tripId}/plan`)).status, 403);
    assert.equal((await unrelatedAgent.get(`/api/trips/${tripId}/locations`)).status, 403);
    assert.equal((await unrelatedAgent.get(`/api/trips/${tripId}/chat`)).status, 403);
    assert.equal((await unrelatedAgent.get(`/api/trips/${tripId}/map`)).status, 403);
    assert.equal((await unrelatedAgent.get(`/api/trips/${tripId}/summary`)).status, 403);
    assert.equal((await unrelatedAgent.post('/api/admin/venues')).status, 403); // AC-01.6
    assert.equal((await unrelatedAgent.patch('/api/admin/reviews/1')).status, 403); // AC-18.6

    // Gezi Üyesi -> planı görebilir (200), düzenleyemez/işaretleyemez (403, AC-06.6)
    assert.equal((await memberAgent.get(`/api/trips/${tripId}/plan`)).status, 200);
    assert.equal((await memberAgent.get(`/api/trips/${tripId}/chat`)).status, 200);
    assert.equal((await memberAgent.patch(`/api/trips/${tripId}`)).status, 403);
    assert.equal((await memberAgent.post(`/api/trips/${tripId}/tracking`)).status, 403);
    assert.equal((await memberAgent.put(`/api/trips/${tripId}/meeting-point`)).status, 403);
    const memberSugRes = await memberAgent.post(`/api/trips/${tripId}/suggestions`);
    assert.ok(memberSugRes.status !== 403 && memberSugRes.status !== 401);
    assert.equal((await memberAgent.delete(`/api/trips/${tripId}/members/me`)).status, 200);

    // Gezi Sahibi -> düzenleme ve takip yetkisine sahiptir (403/401 dönmez), geziden ayrılamaz (403)
    const ownerPatchRes = await ownerAgent.patch(`/api/trips/${tripId}`);
    assert.ok(ownerPatchRes.status !== 403 && ownerPatchRes.status !== 401);
    const ownerTrackRes = await ownerAgent.post(`/api/trips/${tripId}/tracking`);
    assert.ok(ownerTrackRes.status !== 403 && ownerTrackRes.status !== 401);
    assert.equal((await ownerAgent.delete(`/api/trips/${tripId}/members/me`)).status, 403);
    assert.equal((await ownerAgent.post('/api/admin/venues')).status, 403);

    // Yönetici -> mekan/ulaşım/yorum erişir (200/201), gezilere/sohbete/konuma erişemez (403)
    assert.equal((await adminAgent.get('/api/venues')).status, 200);
    assert.equal(
      (
        await adminAgent.post('/api/admin/venues').send({
          name: 'Yetki Test Mekanı',
          city: 'İstanbul',
          category: 'Müze',
          latitude: 41.01,
          longitude: 28.98,
          defaultVisitMinutes: 60,
          ticketPriceTl: 0,
          openingHours: {
            mon: { closed: false, open: '09:00', close: '18:00' },
            tue: { closed: false, open: '09:00', close: '18:00' },
            wed: { closed: false, open: '09:00', close: '18:00' },
            thu: { closed: false, open: '09:00', close: '18:00' },
            fri: { closed: false, open: '09:00', close: '18:00' },
            sat: { closed: false, open: '09:00', close: '18:00' },
            sun: { closed: false, open: '09:00', close: '18:00' },
          },
        })
      ).status,
      201,
    );
    assert.equal((await adminAgent.get('/api/admin/transport')).status, 200);
    const adminReviewRes = await adminAgent.patch('/api/admin/reviews/1').send({ isHidden: true });
    assert.ok(adminReviewRes.status !== 403 && adminReviewRes.status !== 401);
    assert.equal((await adminAgent.get('/api/trips')).status, 403);
    assert.equal((await adminAgent.post('/api/trips')).status, 403);
    assert.equal((await adminAgent.get(`/api/trips/${tripId}/plan`)).status, 403);
    assert.equal((await adminAgent.get(`/api/trips/${tripId}/chat`)).status, 403);
    assert.equal((await adminAgent.get(`/api/trips/${tripId}/locations`)).status, 403);
  });
});
