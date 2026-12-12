# GeziRota – Gezi Planlama ve Grup Takip Sistemi

GeziRota; İstanbul, Antalya, Nevşehir (Kapadokya), İzmir ve Muğla şehirleri için 1–7 günlük gezi planları oluşturan, **SRS v1.1** ve **Requirements Review v1.1** dokümanlarına uygun olarak geliştirilen mobil uyumlu bir web uygulamasıdır.

## Teknoloji Yığını ve Mimari

- **Ön Yüz (`@gezirota/client`):** React + Vite + Leaflet / OpenStreetMap (`375 px – 1366 px` arası yatay kaydırmasız, en az `44×44 px` dokunmatik hedefler – NFR-11)
- **Sunucu (`@gezirota/server`):** Node.js (>= 20, ESM) + Express + Helmet + parametreli PostgreSQL sorguları (NFR-06)
- **Veritabanı:** PostgreSQL 15+ (migrasyon dosyaları: `001`–`004`)
- **Gerçek Zamanlı İletişim:** Socket.IO (oturum çerezi/token doğrulamalı `user:{id}` ve `trip:{id}` odaları – NFR-05, NFR-13)
- **Ortak Paket (`@gezirota/shared`):**
  - Merkezi iş kuralları (`BR-01 – BR-20`, `SYSTEM_LIMITS`): [businessRules.js](shared/src/businessRules.js) (C7 / NFR-17)
  - Yerelleştirme (`Europe/Istanbul`, `GG.AA.YYYY`, `SS:DD`, `1.640,00 TL`): [locale.js](shared/src/locale.js) (NFR-16)
  - Yarım değer yukarı yuvarlama: [rounding.js](shared/src/rounding.js) (RR-10)
  - Bölüm 2.3 yetki matrisi: [permissions.js](shared/src/permissions.js) (FR-04 / NFR-05)
  - Mekan/ulaşım, gezi planlama/rota, bütçe ve takip/sosyal yardımcıları: [venueValidation.js](shared/src/venueValidation.js), [tripValidation.js](shared/src/tripValidation.js), [routePlanner.js](shared/src/routePlanner.js), [budgetCalculator.js](shared/src/budgetCalculator.js), [trackingAndSocial.js](shared/src/trackingAndSocial.js)

## Proje Yapısı

```text
gezirota/
├── shared/          # İş kuralları (BR-01–BR-20), yerelleştirme, doğrulama, yetki matrisi ve birim testleri
├── server/          # Express API, PostgreSQL migrasyonları/seed, Socket.IO, M1–M8 servisleri ve testler
├── client/          # React + Vite + Leaflet mobil uyumlu arayüz
├── perf/            # NFR-01 – NFR-03 k6 yük testi ve Node performans ölçüm betikleri
├── .env.example     # Ortam değişkenleri şablonu (C2 / NFR-07)
└── package.json     # Monorepo çalışma alanları ve kök betikler
```

## Kurulum ve İlk Çalıştırma (NFR-18)

### Gereksinimler

- Node.js 20 veya üzeri (önerilen: Node 20/24 LTS)
- PostgreSQL 15 veya üzeri
- İsteğe bağlı yük testi aracı: `k6` (veya yerleşik Node.js benchmark betiği `npm run perf:test`)

### Adımlar

1. **Bağımlılıkları yükleyin:**
   ```bash
   npm install
   ```

2. **Ortam değişkenlerini yapılandırın (C2 / NFR-07):**
   `.env.example` dosyasını `.env` olarak kopyalayıp değerleri doldurun:
   ```bash
   cp .env.example .env
   ```
   > **Güvenlik kuralı:** `.env` dosyası `.gitignore` içindedir; API anahtarları, parolalar ve oturum gizli anahtarları depoya eklenmez.

   | Değişken | Açıklama | Örnek / Varsayılan |
   | --- | --- | --- |
   | `NODE_ENV` | Çalışma ortamı | `development` |
   | `PORT` | Express API portu | `3001` |
   | `CLIENT_ORIGIN` | İstemci CORS adresi | `http://localhost:5173` |
   | `TZ` | Sunucu saat dilimi | `Europe/Istanbul` |
   | `DATABASE_URL` | PostgreSQL bağlantı dizesi | `postgresql://postgres:...@localhost:5432/gezirota` |
   | `TEST_DATABASE_URL` | Entegrasyon / performans test DB | `postgresql://postgres:...@localhost:5432/gezirota_test` |
   | `SESSION_COOKIE_NAME` | Oturum çerezi adı | `gezirota_sid` |
   | `SESSION_COOKIE_SECURE` | HTTPS zorunluluğu | `false` |
   | `BCRYPT_ROUNDS` | Parola hash maliyeti (min `10`) | `10` |
   | `SEED_ADMIN_EMAIL` | Yönetici örnek hesap e-postası | `yonetici@gezirota.local` |
   | `SEED_ADMIN_PASSWORD` | Yönetici örnek hesap parolası | *(ortamdan okunur)* |
   | `SEED_DEMO_PASSWORD` | Örnek Gezgin hesap parolaları | *(ortamdan okunur)* |
   | `ORS_API_BASE_URL` | OpenRouteService temel adresi | `https://api.heigit.org` |
   | `ORS_API_KEY` | Sunucu tarafı ORS anahtarı | *(gizli değer)* |
   | `MOCK_EXTERNAL_SERVICES` | Test/yerel için dış servis taklidi | `false` (`true` önerilir testte) |
   | `ENABLE_TRANSIT` | Toplu taşıma özelliği bayrağı | `true` |
   | `ENABLE_DISCOVER` | Keşfet özelliği bayrağı | `true` |
   | `ENABLE_CHAT` | Grup sohbeti özelliği bayrağı | `true` |
   | `MOCK_NOW` | Test edilebilir sabit sistem saati | *(boş = gerçek saat)* |

3. **PostgreSQL veritabanlarını oluşturun:**
   ```sql
   CREATE DATABASE gezirota;
   CREATE DATABASE gezirota_test;
   ```

4. **Şema geçişlerini ve örnek verileri tek komutla yükleyin (FR-11, NFR-18):**
   ```bash
   npm run setup
   ```
   Bu komut idempotent olarak `npm run db:migrate` (`001`–`004` SQL geçişleri) ve `npm run db:seed` adımlarını çalıştırır.

5. **Uygulamayı başlatın:**
   ```bash
   npm run dev
   ```
   - Ön yüz: `http://localhost:5173`
   - Sunucu API & Socket.IO: `http://localhost:3001`
   - Üretim derlemesi: `npm run build` (`client/dist`) ve `npm start`

## Uygulanan Modüller (M1 – M8)

- **M1 Kullanıcı ve Hesap (`FR-01 – FR-06`):** Kayıt, giriş, 24 saat sunucu tarafı oturum, çıkış, 5 hatalı şifrede 15 dk hesap kilitleme (BR-20), bcrypt parola saklama (NFR-04), profil/şifre değiştirme, 30 gün saklanan uygulama içi bildirim merkezi, Bölüm 2.3 yetki matrisi (`401`/`403`, IDOR engeli).
- **M2 Mekan Kataloğu (`FR-07 – FR-11`):** 5 şehir, 75 mekan, çoklu kategori/ücret/min puan/ad araması filtreleri, puan/ad sıralaması, mekan detayı ve 10'lu sayfalama, Yönetici mekan ekleme/düzenleme (enlem `35.0–43.0`, boylam `25.0–45.0`, haritadan konum seçimi, `Plaj ve koy` `01.05–31.10` varsayılan mevsim, şehir içi benzersiz ad), pasifleştirme/silme engeli ve mevcut gezilere FR-09.4 bildirimi.
- **M3 Gezi Planlama & Otomatik Rota (`FR-12 – FR-23`, `RR-05`, `RR-06`, `RR-20`, `RR-22`):** 1–7 gün, `+180` gün, `4–14` saat, max 6 kişi, max 10 aktif gezi, gün bazında saat istisnası, "Ben seçeyim" / deterministik "Bana öner" (`%60` veya `gün*8`), otomatik rota + BR-11 60 dk öğle molası (`12:00` sınır kuralları), 3 seviyeli kural denetimi & çözüm düğmeleri, onay/düzenlemeye açma/iptal/otomatik durum geçişleri.
- **M4 Harita & Ulaşım Altyapısı (`FR-24 – FR-29`, `BR-08 – BR-10`):** ORS Matrix (`walking`, `driving` +10 dk park, `cycling`), 5 sn zaman aşımı, kısmi kayıt & saatlik yeniden deneme, kota ve 10 dk "Şimdi güncelle" soğuması, Google Routes olmadan BR-10 ortalama formülü ile toplu taşıma, Leaflet + OSM rota haritası (`© OpenStreetMap katkıda bulunanlar`, gün renkleri/sıra numaraları, `route_geometries` önbelleği, mobil tam ekran).
- **M5 Maliyet ve Bütçe (`FR-30`, `BR-12`, `RR-10`):** Yaşa/öğrenci durumuna göre indirimli bilet hesabı, yarım kuruş yukarı yuvarlama, bütçe aşımı uyarısı, üyeye yalnızca kendi payının gösterilmesi.
- **M6 Gezi Takibi (`FR-31 – FR-35`, `RR-04`, `RR-12`, `RR-18`, `RR-21`):** Bugün ekranı, Buradayım / Ayrıldım / Atla (FR-33 tetikleyicisi), sıra atlama seçeneği, 5 dk aynı gün geri alma, `idempotencyKey` çift gönderim koruması, süre dolduğunda uzatma (`+15/+30/+60` dk, BR-05 max `480` dk), `>= 15 dk` gecikmede yeniden planlama + çakışma seçenekleri (`Yarına taşı` max 7 ziyaret, `Süreyi kısalt`, `Plandan çıkar`, `Yine de devam et`), `>= 15 dk` erken bitiş öne çekme ve 150 m doğrusal yakınlık varış sorusu.
- **M7 Grup Gezisi, Keşfet & Bonuslar (`FR-36 – FR-45`, `RR-09`, `RR-17`, `NFR-08`, `NFR-15`, `NFR-19`):** Özel/Bağlantıyla/Herkese Açık görünürlük ve tahmin edilemez paylaşım kodu, Keşfet, katı beyaz listeli önizleme (gizli alanlar API'den asla dönmez), red/çıkarma sonrası 24 sa bekleme, atomik katılma onayı (max 6 kişi), açık onaylı `60 sn` konum paylaşımı (gizlendiğinde/ayrıldığında/bitince anında gizleme ve `<= 5 dk` içinde kalıcı silme), buluşma noktası + 5 sn zaman aşımlı ETA, 1–500 karakter düz metin grup sohbeti (Tamamlandı/İptal'de salt okunur) ve üye mekan önerisi (max 3 bekleyen).
- **M8 Değerlendirme ve Özet (`FR-46 – FR-49`):** Tamamlanmış gezi özeti (harcama yalnızca `Ziyaret Edildi` mekanlardan), ziyaret edilmiş mekana `1–5` puan ve `10–500` karakter yorum, yönetici yorum gizleme, bonus PDF özeti indirme (`GeziRota_<gezi-adi>_ozet.pdf`).

## Temsili Seed Verileri Listesi (FR-11 / A3)

`npm run setup` komutu aşağıdaki örnek hesapları, 5 örnek geziyi ve 75 mekanı oluşturur. Parolalar düz metin olarak depoda yer almaz; `.env` içindeki `SEED_ADMIN_PASSWORD` ve `SEED_DEMO_PASSWORD` değişkenlerinden okunur.

### Örnek Kullanıcı Hesapları

| Ad Soyad | E-posta | Rol | Parola Kaynağı |
| --- | --- | --- | --- |
| Sistem Yöneticisi | `yonetici@gezirota.local` (`SEED_ADMIN_EMAIL`) | `admin` | `SEED_ADMIN_PASSWORD` |
| Ayşe Yılmaz | `ayse@gezirota.local` | `traveler` | `SEED_DEMO_PASSWORD` |
| Mehmet Kaya | `mehmet@gezirota.local` | `traveler` | `SEED_DEMO_PASSWORD` |
| Zeynep Demir | `zeynep@gezirota.local` | `traveler` | `SEED_DEMO_PASSWORD` |

### 5 Gezi Durumu İçin Örnek Geziler

| Gezi Adı | Şehir | Sahip | Durum | Görünürlük | Tarih Aralığı |
| --- | --- | --- | --- | --- | --- |
| İstanbul Tarihi Yarımada (Taslak) | İstanbul | `ayse@gezirota.local` | `draft` | `private` | `10.03.2027 – 11.03.2027` |
| Antalya Bahar Rotası (Planlandı) | Antalya | `ayse@gezirota.local` | `planned` | `public` | `15.05.2027 – 17.05.2027` |
| Kapadokya Keşfi (Devam Ediyor) | Nevşehir (Kapadokya) | `mehmet@gezirota.local` | `in_progress` | `private` | `12.12.2026 – 13.12.2026` |
| İzmir Kültür Turu (Tamamlandı) | İzmir | `zeynep@gezirota.local` | `completed` | `private` | `05.10.2026 – 06.10.2026` |
| Muğla Yaz Planı (İptal Edildi) | Muğla | `mehmet@gezirota.local` | `cancelled` | `private` | `01.11.2026 – 02.11.2026` |

### Ek A'daki 75 Mekanın Temsili Saat ve Bilet Değerleri (`is_placeholder_data = true`)

Her şehirde 15'er olmak üzere toplam 75 mekan ([venuesEkA.js](server/src/db/data/venuesEkA.js)) yüklenir. Dönemsel değişen ücretli müze/ören yeri/deneyim saat ve bilet verileri temsili olarak işaretlenmiştir:

- **İstanbul:** Ayasofya-i Kebir Camii (`09:00–18:30`, `850,00 TL`), Topkapı Sarayı Müzesi (`09:00–18:00`, Salı kapalı, `1.500,00 TL`), Yerebatan Sarnıcı (`09:00–22:00`, `900,00 TL`), İstanbul Arkeoloji Müzeleri (`09:00–18:00`, Pazartesi kapalı, `520,00 TL`), Galata Kulesi (`08:30–23:00`, `1.000,00 TL`), Dolmabahçe Sarayı (`09:00–18:00`, Pazartesi kapalı, `1.200,00 TL`), Kız Kulesi (`09:30–20:00`, `950,00 TL`), Boğaz tekne turu (`10:00–19:00`, `350,00 TL`).
- **Antalya:** Antalya Müzesi (`09:00–18:30`, `520,00 TL`), Düden Şelalesi Parkı (`08:00–19:30`, `70,00 TL`), Kurşunlu Şelalesi (`08:00–19:00`, `65,00 TL`), Perge Antik Kenti (`09:00–18:30`, `380,00 TL`), Aspendos Antik Tiyatrosu (`09:00–18:30`, `520,00 TL`), Tahtalı Dağı Teleferiği (`09:00–18:00`, `1.640,00 TL`), Phaselis Antik Kenti (`09:00–18:30`, `350,00 TL`), Termessos Antik Kenti (`08:30–17:30`, `110,00 TL`).
- **Nevşehir (Kapadokya):** Göreme Açık Hava Müzesi (`09:00–18:30`, `700,00 TL`), Kapadokya balon turu (`05:00–09:00`, özel saat `05:00–08:00`, `4.500,00 TL`), Uçhisar Kalesi (`08:00–20:00`, `220,00 TL`), Paşabağları (`09:00–18:30`, `320,00 TL`), Kaymaklı Yeraltı Şehri (`09:00–18:30`, `450,00 TL`), Derinkuyu Yeraltı Şehri (`09:00–18:30`, `450,00 TL`), Ortahisar Kalesi (`08:30–19:00`, `120,00 TL`), Zelve Açık Hava Müzesi (`09:00–18:30`, `320,00 TL`), Avanos çömlek atölyeleri (`09:00–19:00`, `250,00 TL`).
- **İzmir:** Smyrna Agorası Ören Yeri (`09:00–18:30`, `220,00 TL`), İzmir Arkeoloji Müzesi (`09:00–18:00`, Pazartesi kapalı, `200,00 TL`), Efes Antik Kenti (Selçuk) (`08:00–19:00`, `1.350,00 TL`), Efes Müzesi (`09:00–18:30`, `350,00 TL`), Meryem Ana Evi (`08:00–18:00`, `500,00 TL`), Çeşme Kalesi (`09:00–18:00`, Pazartesi kapalı, `220,00 TL`).
- **Muğla:** Bodrum Kalesi ve Sualtı Arkeoloji Müzesi (`09:00–18:00`, Pazartesi kapalı, `680,00 TL`), Mausoleion (`09:00–18:00`, Pazartesi kapalı, `180,00 TL`), Ölüdeniz Plajı (`08:00–20:00`, `90,00 TL`), Kelebekler Vadisi (`08:30–19:30`, `120,00 TL`), Babadağ yamaç paraşütü (`08:30–18:30`, `4.200,00 TL`), Saklıkent Kanyonu (`08:30–19:00`, `75,00 TL`), Kayaköy (`08:30–19:00`, `120,00 TL`), Kaunos Antik Kenti ve Kral Mezarları (`09:00–18:30`, `220,00 TL`), İztuzu Plajı (`08:00–20:00`, `50,00 TL`), Marmaris Kalesi (`09:00–18:00`, Pazartesi kapalı, `180,00 TL`).

*(Ücretsiz açık alanlar, parklar, camiler ve ücretsiz plajlar `0,00 TL` ile tanımlıdır; `Plaj ve koy` kategorisindeki mekanlar varsayılan `01.05–31.10` mevsim kısıtına sahiptir.)*

## API ve WebSocket Özeti

### REST API Uç Noktaları

| Modül | Yöntem & Yol | Açıklama | Yetki |
| --- | --- | --- | --- |
| Sistem | `GET /api/health` | Sağlık kontrolü ve `Europe/Istanbul` zamanı | Herkese açık |
| M1 | `POST /api/auth/register`, `login`, `logout`, `GET /me` | Kayıt, giriş, çıkış, aktif oturum | Ziyaretçi / Oturumlu |
| M1 | `GET / PATCH /api/profile`, `PUT /api/profile/password` | Profil, katılma istekleri, şifre değiştirme | Oturumlu |
| M1 | `GET / PATCH /api/notifications` | Bildirim listesi ve okundu işaretleme | Oturumlu |
| M2 | `GET /api/venues`, `GET /api/venues/:id` | Şehir/kategori/ücret/puan/ad filtreli listeleme ve detay | Oturumlu |
| M2 | `POST / PUT /api/admin/venues`, `PATCH /:id/status`, `DELETE /:id` | Mekan ekleme, düzenleme, pasifleştirme/silme | Yönetici |
| M4 | `GET /api/transport/transition`, `GET /api/admin/transport`, `POST /refresh`, `GET / PUT /speeds` | Geçiş süresi, matris yönetimi ve hız ayarları | Oturumlu / Yönetici |
| M3 | `GET / POST /api/trips`, `GET /api/trips/:id/plan`, `PATCH /api/trips/:id` | Gezilerim, yeni gezi, plan detayı | Gezgin / Sahip / Üye |
| M3 | `POST / DELETE /api/trips/:id/list`, `POST /suggest`, `POST /route`, `POST /plan/edit` | Liste, öner, rota oluştur, elle düzenleme | Sahip |
| M3 | `POST /api/trips/:id/approve`, `reopen`, `cancel`, `finish` | Onay, düzenlemeye açma, iptal, tamamlama | Sahip |
| M6 | `GET /api/trips/:id/today`, `POST /tracking`, `POST /proximity-check` | Bugün ekranı, Buradayım/Ayrıldım/Atla/Geri al/Uzat/Yeniden planla, 150m kontrol | Sahip (okuma: Üye) |
| M4/M7 | `GET /api/trips/:id/map`, `GET /api/discover`, `GET /api/trips/:id/preview`, `/preview/code/:code` | Harita rotası, Keşfet, NFR-19 önizleme | Sahip / Üye / Gezgin |
| M7 | `PATCH /api/trips/:id/visibility`, `POST /join-requests`, `DELETE /join-requests/:id` | Görünürlük/paylaşım kodu, katılma isteği ve geri çekme | Sahip / Gezgin |
| M7 | `GET /api/trips/:id/group`, `POST /join-requests/:reqId/decision`, `DELETE /members/me`, `/:memberId` | Grup yönetimi, atomik onay/ret, ayrılma/çıkarma | Sahip / Üye |
| M7 | `GET / PUT /api/trips/:id/locations`, `GET / POST /chat`, `PUT /meeting-point`, `GET /eta`, `POST /suggestions`, `POST /suggestions/:sId/decision` | Konum paylaşımı, grup sohbeti, buluşma noktası/ETA, mekan önerisi | Sahip / Üye |
| M8 | `GET /api/trips/:id/summary`, `GET /summary/pdf`, `POST /reviews`, `DELETE /api/reviews/:id` | Gezi özeti, PDF indirme, puan/yorum | Sahip / Üye |
| M8 | `GET /api/admin/reviews`, `PATCH /api/admin/reviews/:id` | Yorum listeleme ve gizleme/gösterme | Yönetici |

### Socket.IO Olayları (`NFR-05`, `NFR-13`)

- **Bağlantı doğrulaması:** El sıkışmada oturum çerezi (`gezirota_sid`) veya `auth.token` doğrulanır; doğrulanan kullanıcı `user:{userId}` odasına alınır.
- **İstemci → Sunucu:** `trip:join` (`tripId`, yalnız gezinin sahibi/üyesi kabul edilir; admin ve ilgisiz kullanıcılar reddedilir), `trip:leave` (`tripId`).
- **Sunucu → İstemci:** `notification:unread_count`, `notification:new`, `chat:message`, `location:update`, `meeting_point:update`.

## Testler, Kod Kapsamı ve Performans Ölçümü

```bash
# 1. Tüm birim ve PostgreSQL entegrasyon testleri (M1–M8 + Faz 5 güvenlik testleri)
npm test

# 2. Yalnızca veritabanı gerektirmeyen birim ve güvenlik/gizli bilgi testleri
npm run test:unit

# 3. Kod kapsamı raporu (SC-06 hedefi: statement/line >= %80, branch >= %70)
npm run test:coverage

# 4. Node.js performans ölçüm betiği (NFR-01 – NFR-03: 20 eş zamanlı kullanıcı + 35x tekrar)
npm run perf:test

# 5. k6 yük testi (kuruluysa k6 CLI ile çalışır)
BASE_URL=http://localhost:3001 DEMO_PASSWORD=<SEED_DEMO_PASSWORD> k6 run perf/k6-load-test.js
```
