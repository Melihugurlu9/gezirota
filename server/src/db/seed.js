import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { CITIES, TRANSPORT_MODES } from '@gezirota/shared/businessRules';
import { validatePassword } from '@gezirota/shared/validation';
import { env } from '../config/env.js';
import { getPool, closePool } from './pool.js';
import { EK_A_VENUES } from './data/venuesEkA.js';

/**
 * Tek Komutla İdempotent Örnek Veri Yükleyici (FR-11, C2, NFR-04, NFR-07, NFR-18)
 *
 * Oluşturulan veriler:
 *  - 1 Yönetici + 3 Gezgin hesabı (parolalar SEED_ADMIN_PASSWORD / SEED_DEMO_PASSWORD env değişkenlerinden)
 *  - Ek A'daki 5 şehrin 75 mekanı (her şehirde 15 mekan)
 *  - 5 gezi durumunun her biri (Taslak, Planlandı, Devam Ediyor, Tamamlandı, İptal Edildi) için örnek gezi
 *  - Örnek yorumlar ve MOCK_EXTERNAL_SERVICES=true ise örnek ulaşım süre matrisi
 */
export async function runSeed(pool = getPool()) {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'yonetici@gezirota.local').trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  const demoPassword = process.env.SEED_DEMO_PASSWORD;

  if (!adminPassword || !demoPassword) {
    throw new Error(
      'SEED_ADMIN_PASSWORD ve SEED_DEMO_PASSWORD ortam değişkenleri tanımlı olmalıdır (bkz. .env.example).',
    );
  }

  if (validatePassword(adminPassword) || validatePassword(demoPassword)) {
    throw new Error(
      'Seed parolaları FR-01 kuralına uymalıdır (8–64 karakter, en az bir harf ve en az bir rakam).',
    );
  }

  const adminHash = await bcrypt.hash(adminPassword, env.bcryptRounds);
  const demoHash = await bcrypt.hash(demoPassword, env.bcryptRounds);

  const seedUsers = [
    { fullName: 'Sistem Yöneticisi', email: adminEmail, passwordHash: adminHash, role: 'admin' },
    { fullName: 'Ayşe Yılmaz', email: 'ayse@gezirota.local', passwordHash: demoHash, role: 'traveler' },
    { fullName: 'Mehmet Kaya', email: 'mehmet@gezirota.local', passwordHash: demoHash, role: 'traveler' },
    { fullName: 'Zeynep Demir', email: 'zeynep@gezirota.local', passwordHash: demoHash, role: 'traveler' },
  ];

  const userIdsByEmail = {};
  const createdUsers = [];

  for (const u of seedUsers) {
    const existing = await pool.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [u.email]);
    if (existing.rowCount === 0) {
      const ins = await pool.query(
        `INSERT INTO users (full_name, email, password_hash, role)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [u.fullName, u.email, u.passwordHash, u.role],
      );
      userIdsByEmail[u.email] = Number(ins.rows[0].id);
      createdUsers.push(`${u.email} (${u.role})`);
    } else {
      userIdsByEmail[u.email] = Number(existing.rows[0].id);
    }
  }

  // 2. Ek A'daki 75 mekan (idempotent ekleme)
  let venuesInserted = 0;
  for (const v of EK_A_VENUES) {
    const existing = await pool.query(
      'SELECT id FROM venues WHERE city = $1 AND LOWER(name) = LOWER($2)',
      [v.city, v.name],
    );
    if (existing.rowCount === 0) {
      await pool.query(
        `INSERT INTO venues (
          name, city, category, latitude, longitude, opening_hours,
          default_visit_minutes, ticket_price_tl, season_start, season_end,
          special_time_start, special_time_end, description, status,
          transport_data_status, is_placeholder_data
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, 'active', 'pending', $14)`,
        [
          v.name,
          v.city,
          v.category,
          v.latitude,
          v.longitude,
          JSON.stringify(v.openingHours),
          v.defaultVisitMinutes,
          v.ticketPriceTl,
          v.seasonStart || null,
          v.seasonEnd || null,
          v.specialTimeStart || null,
          v.specialTimeEnd || null,
          v.description || '',
          Boolean(v.isPlaceholderData),
        ],
      );
      venuesInserted += 1;
    }
  }

  // Tüm mekanların id'lerini şehir bazında topla
  const venueRows = await pool.query('SELECT id, name, city, latitude, longitude FROM venues ORDER BY id ASC');
  const venueByCityAndName = new Map();
  const venuesByCity = new Map();
  for (const row of venueRows.rows) {
    venueByCityAndName.set(`${row.city}::${row.name}`, row);
    if (!venuesByCity.has(row.city)) venuesByCity.set(row.city, []);
    venuesByCity.get(row.city).push(row);
  }

  // 3. MOCK_EXTERNAL_SERVICES=true ise (yerel geliştirme/demo) süre tablosunu doldur
  let travelTimesSeeded = 0;
  if (env.mockExternalServices || process.argv.includes('--with-mock-transport')) {
    const modes = [
      { mode: TRANSPORT_MODES.WALKING, speedKmh: 4.5 },
      { mode: TRANSPORT_MODES.DRIVING, speedKmh: 28.0 },
      { mode: TRANSPORT_MODES.CYCLING, speedKmh: 14.0 },
    ];
    for (const city of CITIES) {
      const cityVenues = venuesByCity.get(city) || [];
      for (const { mode, speedKmh } of modes) {
        const values = [];
        const params = [];
        let pIdx = 1;
        for (let i = 0; i < cityVenues.length; i += 1) {
          for (let j = 0; j < cityVenues.length; j += 1) {
            if (i === j) continue;
            const a = cityVenues[i];
            const b = cityVenues[j];
            const dLat = (b.latitude - a.latitude) * 111000;
            const dLng = (b.longitude - a.longitude) * 85000;
            const roadMeters = Math.max(250, Math.round(Math.hypot(dLat, dLng) * 1.32));
            const durationSec = Math.max(60, Math.round((roadMeters / 1000 / speedKmh) * 3600));
            values.push(`($${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, 'real')`);
            params.push(city, a.id, b.id, mode, durationSec, roadMeters);
          }
        }
        if (values.length > 0) {
          const ins = await pool.query(
            `INSERT INTO travel_times (city, from_venue_id, to_venue_id, transport_mode, duration_seconds, distance_meters, source)
             VALUES ${values.join(', ')}
             ON CONFLICT (from_venue_id, to_venue_id, transport_mode) DO NOTHING`,
            params,
          );
          travelTimesSeeded += ins.rowCount;
        }
        await pool.query(
          `INSERT INTO transport_sync_status (city, transport_mode, last_success_at, last_attempt_at, last_error)
           VALUES ($1, $2, NOW(), NOW(), NULL)
           ON CONFLICT (city, transport_mode) DO NOTHING`,
          [city, mode],
        );
      }
    }
    await pool.query(`UPDATE venues SET transport_data_status = 'ready' WHERE status = 'active'`);
  }

  // 4. 5 Gezi Durumu İçin Örnek Geziler (FR-11.1)
  const ayseId = userIdsByEmail['ayse@gezirota.local'];
  const mehmetId = userIdsByEmail['mehmet@gezirota.local'];
  const zeynepId = userIdsByEmail['zeynep@gezirota.local'];

  const sampleTrips = [
    {
      name: 'İstanbul Tarihi Yarımada (Taslak)',
      city: 'İstanbul',
      ownerId: ayseId,
      startDate: '2027-03-10',
      endDate: '2027-03-11',
      status: 'draft',
      visibility: 'private',
      venueNames: ['Ayasofya-i Kebir Camii', 'Topkapı Sarayı Müzesi'],
    },
    {
      name: 'Antalya Bahar Rotası (Planlandı)',
      city: 'Antalya',
      ownerId: ayseId,
      startDate: '2027-05-15',
      endDate: '2027-05-17',
      status: 'planned',
      visibility: 'public',
      venueNames: ['Kaleiçi', 'Antalya Müzesi', 'Konyaaltı Plajı'],
    },
    {
      name: 'Kapadokya Keşfi (Devam Ediyor)',
      city: 'Nevşehir (Kapadokya)',
      ownerId: mehmetId,
      startDate: '2026-12-12',
      endDate: '2026-12-13',
      status: 'in_progress',
      visibility: 'private',
      venueNames: ['Göreme Açık Hava Müzesi', 'Uçhisar Kalesi'],
    },
    {
      name: 'İzmir Kültür Turu (Tamamlandı)',
      city: 'İzmir',
      ownerId: zeynepId,
      startDate: '2026-10-05',
      endDate: '2026-10-06',
      status: 'completed',
      visibility: 'private',
      venueNames: ['Konak Meydanı ve Saat Kulesi', 'Efes Antik Kenti (Selçuk)'],
    },
    {
      name: 'Muğla Yaz Planı (İptal Edildi)',
      city: 'Muğla',
      ownerId: mehmetId,
      startDate: '2026-11-01',
      endDate: '2026-11-02',
      status: 'cancelled',
      visibility: 'private',
      venueNames: ['Bodrum Kalesi ve Sualtı Arkeoloji Müzesi', 'Ölüdeniz Plajı'],
    },
  ];

  let tripsCreated = 0;
  for (const t of sampleTrips) {
    const existingTrip = await pool.query(
      'SELECT id FROM trips WHERE owner_id = $1 AND name = $2',
      [t.ownerId, t.name],
    );
    if (existingTrip.rowCount > 0) continue;

    const tripRes = await pool.query(
      `INSERT INTO trips (owner_id, name, city, start_date, end_date, status, visibility, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        t.ownerId,
        t.name,
        t.city,
        t.startDate,
        t.endDate,
        t.status,
        t.visibility,
        ['planned', 'in_progress', 'completed'].includes(t.status) ? new Date() : null,
      ],
    );
    const tripId = Number(tripRes.rows[0].id);
    tripsCreated += 1;

    await pool.query(
      `INSERT INTO trip_people (trip_id, user_id, age_group, is_student, role)
       VALUES ($1, $2, '18-64', FALSE, 'owner')`,
      [tripId, t.ownerId],
    );

    // Örnek gezi günü ve plan etkinliği
    await pool.query(
      `INSERT INTO trip_days (trip_id, day_index, trip_date, is_valid)
       VALUES ($1, 1, $2, TRUE)`,
      [tripId, t.startDate],
    );

    let pos = 1;
    for (const vName of t.venueNames) {
      const venue = venueByCityAndName.get(`${t.city}::${vName}`);
      if (!venue) continue;
      await pool.query(
        `INSERT INTO trip_list_items (trip_id, venue_id, position, is_placed)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (trip_id, venue_id) DO NOTHING`,
        [tripId, venue.id, pos, pos === 1],
      );
      if (pos === 1) {
        await pool.query(
          `INSERT INTO plan_events (trip_id, day_index, event_order, event_type, start_time, end_time, venue_id, visit_minutes, visit_status)
           VALUES ($1, 1, 1, 'visit', '09:00', '10:30', $2, 90, $3)`,
          [tripId, venue.id, t.status === 'completed' ? 'visited' : 'pending'],
        );
      }
      pos += 1;
    }
  }

  // 5. Örnek yorumlar (FR-07 / FR-08 ekranları için)
  const sampleReviews = [
    {
      userId: zeynepId,
      city: 'İstanbul',
      venueName: 'Ayasofya-i Kebir Camii',
      rating: 5,
      comment: 'Tarihi dokusu ve atmosferiyle mutlaka görülmesi gereken bir yapı.',
    },
    {
      userId: ayseId,
      city: 'Antalya',
      venueName: 'Kaleiçi',
      rating: 5,
      comment: 'Akşam yürüyüşü ve tarihi sokakları için harika bir bölge.',
    },
    {
      userId: mehmetId,
      city: 'İzmir',
      venueName: 'Efes Antik Kenti (Selçuk)',
      rating: 4,
      comment: 'Çok geniş bir alan, en az 3 saat ayırmanızı öneririm.',
    },
  ];

  for (const r of sampleReviews) {
    const venue = venueByCityAndName.get(`${r.city}::${r.venueName}`);
    if (!venue) continue;
    await pool.query(
      `INSERT INTO reviews (user_id, venue_id, rating, comment, is_hidden)
       VALUES ($1, $2, $3, $4, FALSE)
       ON CONFLICT (user_id, venue_id) DO NOTHING`,
      [r.userId, venue.id, r.rating, r.comment],
    );
  }

  return {
    createdUsers,
    venuesInserted,
    totalVenues: venueRows.rowCount,
    travelTimesSeeded,
    tripsCreated,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSeed()
    .then((summary) => {
      console.log(
        `Seed tamamlandı: ${summary.venuesInserted} yeni mekan (toplam ${summary.totalVenues}), ${summary.tripsCreated} yeni örnek gezi, ${summary.createdUsers.length} yeni kullanıcı.`,
      );
      return closePool();
    })
    .catch(async (err) => {
      console.error('Örnek veri yükleme hatası:', err.message);
      await closePool().catch(() => {});
      process.exit(1);
    });
}
