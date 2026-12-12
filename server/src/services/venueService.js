import {
  CITIES,
  SYSTEM_LIMITS,
  VENUE_CATEGORIES,
} from '@gezirota/shared/businessRules';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { roundRating } from '@gezirota/shared/rounding';
import { checkVisitConstraints, validateVenueInput } from '@gezirota/shared/venueValidation';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { createNotification } from './notificationService.js';
import { refreshCityAllModes } from './transportService.js';

function formatVenueDto(row) {
  const reviewCount = Number(row.review_count || 0);
  const rawAvg = row.raw_avg !== null && row.raw_avg !== undefined ? Number(row.raw_avg) : null;
  const ratingAvg = reviewCount > 0 && rawAvg !== null ? roundRating(rawAvg) : null;

  return {
    id: Number(row.id),
    name: row.name,
    city: row.city,
    category: row.category,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    openingHours: row.opening_hours,
    defaultVisitMinutes: Number(row.default_visit_minutes),
    ticketPriceTl: Number(row.ticket_price_tl),
    seasonStart: row.season_start,
    seasonEnd: row.season_end,
    specialTimeStart: row.special_time_start,
    specialTimeEnd: row.special_time_end,
    description: row.description || '',
    status: row.status,
    transportDataStatus: row.transport_data_status,
    isPlaceholderData: Boolean(row.is_placeholder_data),
    ratingAvg,
    reviewCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * FR-07: Mekan listeleme, filtreleme ve sıralama.
 */
export async function listVenues({
  city,
  categories = [],
  priceFilter = 'all',
  minRating = null,
  search = '',
  sort = 'rating',
  includePassive = false,
} = {}) {
  const selectedCity = city || CITIES[0];
  if (!CITIES.includes(selectedCity)) {
    throw new AppError(400, 'Geçerli bir şehir seçin.', { code: 'INVALID_CITY' });
  }

  const normalizedCategories = (Array.isArray(categories) ? categories : [categories])
    .map((c) => String(c).trim())
    .filter(Boolean);

  for (const cat of normalizedCategories) {
    if (!VENUE_CATEGORIES.includes(cat)) {
      throw new AppError(400, `Geçersiz kategori: ${cat}`, { code: 'INVALID_CATEGORY' });
    }
  }

  if (!['all', 'free', 'paid'].includes(priceFilter)) {
    throw new AppError(400, 'Geçersiz ücret filtresi.', { code: 'INVALID_PRICE_FILTER' });
  }

  let parsedMinRating = null;
  if (minRating !== null && minRating !== undefined && minRating !== '') {
    parsedMinRating = Number(minRating);
    if (!Number.isInteger(parsedMinRating) || parsedMinRating < 1 || parsedMinRating > 5) {
      throw new AppError(400, 'En düşük puan 1–5 arasında tam sayı olmalıdır.', {
        code: 'INVALID_MIN_RATING',
      });
    }
  }

  if (!['rating', 'name'].includes(sort)) {
    throw new AppError(400, 'Geçersiz sıralama seçeneği.', { code: 'INVALID_SORT' });
  }

  const params = [selectedCity];
  const conditions = ['v.city = $1'];

  if (!includePassive) {
    conditions.push(`v.status = 'active'`);
  }

  if (normalizedCategories.length > 0) {
    params.push(normalizedCategories);
    conditions.push(`v.category = ANY($${params.length}::text[])`);
  }

  if (priceFilter === 'free') {
    conditions.push('v.ticket_price_tl = 0');
  } else if (priceFilter === 'paid') {
    conditions.push('v.ticket_price_tl > 0');
  }

  const sql = `
    SELECT
      v.*,
      COALESCE(AVG(r.rating) FILTER (WHERE r.is_hidden = FALSE), NULL)::float AS raw_avg,
      COUNT(r.id) FILTER (WHERE r.is_hidden = FALSE)::int AS review_count
    FROM venues v
    LEFT JOIN reviews r ON r.venue_id = v.id
    WHERE ${conditions.join(' AND ')}
    GROUP BY v.id
  `;

  const result = await query(sql, params);
  let venues = result.rows.map(formatVenueDto);

  // FR-07.2: Ad araması (en az 2 karakter, büyük/küçük harfe duyarsız Türkçe)
  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch.length >= SYSTEM_LIMITS.VENUE_SEARCH_MIN_LENGTH) {
    const needle = trimmedSearch.toLocaleLowerCase('tr');
    venues = venues.filter((v) => v.name.toLocaleLowerCase('tr').includes(needle));
  }

  // FR-07.2: En düşük puan (puanı olmayan mekanlar listelenmez)
  if (parsedMinRating !== null) {
    venues = venues.filter((v) => v.ratingAvg !== null && v.ratingAvg >= parsedMinRating);
  }

  // FR-07.3: Sıralama (Puan azalan, puansızlar sonda, eşitlikte ad A-Z; veya Ad A-Z)
  venues.sort((a, b) => {
    if (sort === 'name') {
      return a.name.localeCompare(b.name, 'tr');
    }
    if (a.ratingAvg === null && b.ratingAvg === null) {
      return a.name.localeCompare(b.name, 'tr');
    }
    if (a.ratingAvg === null) return 1;
    if (b.ratingAvg === null) return -1;
    if (b.ratingAvg !== a.ratingAvg) {
      return b.ratingAvg - a.ratingAvg;
    }
    return a.name.localeCompare(b.name, 'tr');
  });

  return {
    city: selectedCity,
    venues,
    emptyMessage: venues.length === 0 ? 'Aramanıza uygun mekan bulunamadı.' : null,
  };
}

/**
 * FR-08: Mekan detayı ve sayfalanmış gizlenmemiş yorumlar (sayfa başına 10).
 */
export async function getVenueDetail(venueId, { page = 1, includePassive = false } = {}) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const venueRes = await query(
    `SELECT
       v.*,
       COALESCE(AVG(r.rating) FILTER (WHERE r.is_hidden = FALSE), NULL)::float AS raw_avg,
       COUNT(r.id) FILTER (WHERE r.is_hidden = FALSE)::int AS review_count
     FROM venues v
     LEFT JOIN reviews r ON r.venue_id = v.id
     WHERE v.id = $1
     GROUP BY v.id`,
    [id],
  );

  if (venueRes.rowCount === 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const venue = formatVenueDto(venueRes.rows[0]);
  if (venue.status === 'passive' && !includePassive) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const pageSize = SYSTEM_LIMITS.REVIEWS_PAGE_SIZE;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const offset = (pageNum - 1) * pageSize;

  const reviewsRes = await query(
    `SELECT r.id, r.rating, r.comment, r.created_at, u.full_name AS author_name
     FROM reviews r
     INNER JOIN users u ON u.id = r.user_id
     WHERE r.venue_id = $1 AND r.is_hidden = FALSE
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $2 OFFSET $3`,
    [id, pageSize, offset],
  );

  const totalReviews = venue.reviewCount;
  const totalPages = Math.max(1, Math.ceil(totalReviews / pageSize));

  return {
    venue,
    reviews: reviewsRes.rows.map((r) => ({
      id: Number(r.id),
      rating: Number(r.rating),
      comment: r.comment,
      authorName: r.author_name,
      createdAt: r.created_at,
    })),
    pagination: {
      page: pageNum,
      pageSize,
      totalCount: totalReviews,
      totalPages,
    },
  };
}

/**
 * FR-09: Yeni mekan ekleme (Yönetici).
 */
export async function createVenue(payload, { syncTransport = true } = {}) {
  const validation = validateVenueInput(payload, { isUpdate: false });
  if (!validation.valid) {
    throw new AppError(400, 'Lütfen mekan bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;

  const existingInCity = await query('SELECT id, name FROM venues WHERE city = $1', [s.city]);
  const targetLower = s.name.toLocaleLowerCase('tr');
  if (existingInCity.rows.some((r) => r.name.toLocaleLowerCase('tr') === targetLower)) {
    throw new AppError(409, 'Bu şehirde aynı isimde bir mekan zaten mevcut.', {
      code: 'VENUE_NAME_EXISTS',
      fieldErrors: { name: 'Bu şehirde aynı isimde bir mekan zaten mevcut.' },
    });
  }

  const current = now();
  const inserted = await query(
    `INSERT INTO venues (
      name, city, category, latitude, longitude, opening_hours,
      default_visit_minutes, ticket_price_tl, season_start, season_end,
      special_time_start, special_time_end, description, status,
      transport_data_status, is_placeholder_data, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, 'active', 'pending', $14, $15, $15)
    RETURNING *, NULL::float AS raw_avg, 0::int AS review_count`,
    [
      s.name,
      s.city,
      s.category,
      s.latitude,
      s.longitude,
      JSON.stringify(s.openingHours),
      s.defaultVisitMinutes,
      s.ticketPriceTl,
      s.seasonStart,
      s.seasonEnd,
      s.specialTimeStart,
      s.specialTimeEnd,
      s.description,
      s.isPlaceholderData,
      current,
    ],
  );

  let venue = formatVenueDto(inserted.rows[0]);

  if (syncTransport) {
    await refreshCityAllModes(venue.city).catch(() => {});
    const refreshed = await query(
      `SELECT v.*, NULL::float AS raw_avg, 0::int AS review_count
       FROM venues v WHERE v.id = $1`,
      [venue.id],
    );
    if (refreshed.rowCount > 0) {
      venue = formatVenueDto(refreshed.rows[0]);
    }
  }

  return venue;
}

/**
 * FR-09.4: Saat, kapalı gün, mevsim veya özel saat değiştiğinde mevcut gezileri yeniden denetler.
 */
async function revalidateAffectedTrips(venue) {
  const affectedRes = await query(
    `SELECT
       pe.id AS event_id,
       pe.trip_id,
       pe.day_index,
       pe.start_time,
       pe.end_time,
       pe.visit_status,
       t.name AS trip_name,
       t.owner_id,
       t.status AS trip_status,
       td.id AS trip_day_id,
       td.trip_date,
       td.validation_issues
     FROM plan_events pe
     INNER JOIN trips t ON t.id = pe.trip_id
     INNER JOIN trip_days td ON td.trip_id = pe.trip_id AND td.day_index = pe.day_index
     WHERE pe.venue_id = $1
       AND pe.event_type = 'visit'
       AND (
         t.status IN ('draft', 'planned')
         OR (t.status = 'in_progress' AND pe.visit_status = 'pending')
       )`,
    [venue.id],
  );

  const notifiedTrips = new Map();

  for (const row of affectedRes.rows) {
    const isoDate =
      row.trip_date instanceof Date
        ? toIstanbulDateKey(row.trip_date)
        : String(row.trip_date).slice(0, 10);

    const check = checkVisitConstraints({
      isoDate,
      startTime: row.start_time,
      endTime: row.end_time,
      openingHours: venue.openingHours,
      seasonStart: venue.seasonStart,
      seasonEnd: venue.seasonEnd,
      specialTimeStart: venue.specialTimeStart,
      specialTimeEnd: venue.specialTimeEnd,
    });

    if (!check.valid) {
      const existingIssues = Array.isArray(row.validation_issues) ? row.validation_issues : [];
      const mergedIssues = [
        ...existingIssues.filter((item) => item?.venueId !== venue.id),
        ...check.issues.map((msg) => ({
          venueId: venue.id,
          venueName: venue.name,
          message: `${venue.name}: ${msg}`,
        })),
      ];

      await query(
        `UPDATE trip_days
         SET is_valid = FALSE, validation_issues = $1::jsonb
         WHERE id = $2`,
        [JSON.stringify(mergedIssues), row.trip_day_id],
      );

      if (!notifiedTrips.has(row.trip_id)) {
        notifiedTrips.set(row.trip_id, {
          ownerId: Number(row.owner_id),
          tripId: Number(row.trip_id),
          tripName: row.trip_name,
          days: new Set(),
        });
      }
      notifiedTrips.get(row.trip_id).days.add(row.day_index);
    }
  }

  for (const info of notifiedTrips.values()) {
    const dayList = Array.from(info.days)
      .sort((a, b) => a - b)
      .map((d) => `${d}. gün`)
      .join(', ');
    await createNotification({
      userId: info.ownerId,
      type: NOTIFICATION_TYPES.VENUE_CHANGE_AFFECTED_PLAN,
      message: `${venue.name} bilgisindeki değişiklik "${info.tripName}" gezisinin ${dayList} planını etkiledi (Uygun değil).`,
      link: '/gezilerim',
      tripId: info.tripId,
    });
  }

  return notifiedTrips.size;
}

/**
 * FR-09: Mekan düzenleme (Yönetici).
 */
export async function updateVenue(venueId, payload, { syncTransport = true } = {}) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const existingRes = await query('SELECT * FROM venues WHERE id = $1', [id]);
  if (existingRes.rowCount === 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }
  const existing = existingRes.rows[0];

  // FR-09.1: Şehir mekan oluşturulduktan sonra değiştirilemez
  if (payload?.city !== undefined && String(payload.city).trim() !== existing.city) {
    throw new AppError(400, 'Şehir mekan oluşturulduktan sonra değiştirilemez.', {
      code: 'CITY_IMMUTABLE',
      fieldErrors: { city: 'Şehir mekan oluşturulduktan sonra değiştirilemez.' },
    });
  }

  const validation = validateVenueInput(
    { ...payload, city: existing.city },
    { isUpdate: true },
  );
  if (!validation.valid) {
    throw new AppError(400, 'Lütfen mekan bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;

  const existingInCity = await query('SELECT id, name FROM venues WHERE city = $1 AND id <> $2', [
    existing.city,
    id,
  ]);
  const targetLower = s.name.toLocaleLowerCase('tr');
  if (existingInCity.rows.some((r) => r.name.toLocaleLowerCase('tr') === targetLower)) {
    throw new AppError(409, 'Bu şehirde aynı isimde bir mekan zaten mevcut.', {
      code: 'VENUE_NAME_EXISTS',
      fieldErrors: { name: 'Bu şehirde aynı isimde bir mekan zaten mevcut.' },
    });
  }

  const locationChanged =
    Math.abs(Number(existing.latitude) - s.latitude) > 1e-6 ||
    Math.abs(Number(existing.longitude) - s.longitude) > 1e-6;

  const scheduleChanged =
    JSON.stringify(existing.opening_hours) !== JSON.stringify(s.openingHours) ||
    (existing.season_start || null) !== s.seasonStart ||
    (existing.season_end || null) !== s.seasonEnd ||
    (existing.special_time_start || null) !== s.specialTimeStart ||
    (existing.special_time_end || null) !== s.specialTimeEnd;

  const current = now();
  const nextTransportStatus = locationChanged ? 'pending' : existing.transport_data_status;

  await query(
    `UPDATE venues
     SET
       name = $1,
       category = $2,
       latitude = $3,
       longitude = $4,
       opening_hours = $5::jsonb,
       default_visit_minutes = $6,
       ticket_price_tl = $7,
       season_start = $8,
       season_end = $9,
       special_time_start = $10,
       special_time_end = $11,
       description = $12,
       transport_data_status = $13,
       is_placeholder_data = $14,
       updated_at = $15
     WHERE id = $16`,
    [
      s.name,
      s.category,
      s.latitude,
      s.longitude,
      JSON.stringify(s.openingHours),
      s.defaultVisitMinutes,
      s.ticketPriceTl,
      s.seasonStart,
      s.seasonEnd,
      s.specialTimeStart,
      s.specialTimeEnd,
      s.description,
      nextTransportStatus,
      s.isPlaceholderData,
      current,
      id,
    ],
  );

  const detail = await getVenueDetail(id, { includePassive: true });
  let affectedTripsCount = 0;

  if (scheduleChanged) {
    affectedTripsCount = await revalidateAffectedTrips(detail.venue);
  }

  if (locationChanged && syncTransport) {
    await refreshCityAllModes(existing.city).catch(() => {});
  }

  const finalDetail = await getVenueDetail(id, { includePassive: true });
  return {
    venue: finalDetail.venue,
    affectedTripsCount,
  };
}

/**
 * FR-10.3–10.4: Mekan pasifleştirme / tekrar aktifleştirme (Yönetici).
 */
export async function setVenueStatus(venueId, status) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }
  if (!['active', 'passive'].includes(status)) {
    throw new AppError(400, 'Geçersiz mekan durumu.', { code: 'INVALID_STATUS' });
  }

  const res = await query(
    `UPDATE venues
     SET status = $1, updated_at = $2
     WHERE id = $3
     RETURNING id`,
    [status, now(), id],
  );

  if (res.rowCount === 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const detail = await getVenueDetail(id, { includePassive: true });
  return detail.venue;
}

/**
 * FR-10.1–10.2: Mekan silme (Yönetici).
 * Herhangi bir gezide kullanılmış mekan silinemez.
 */
export async function deleteVenue(venueId) {
  const id = Number(venueId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const existing = await query('SELECT id FROM venues WHERE id = $1', [id]);
  if (existing.rowCount === 0) {
    throw new AppError(404, 'Mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }

  const usageRes = await query(
    `SELECT
       EXISTS (SELECT 1 FROM trip_list_items WHERE venue_id = $1)
       OR EXISTS (SELECT 1 FROM plan_events WHERE venue_id = $1) AS is_used`,
    [id],
  );

  if (usageRes.rows[0].is_used) {
    throw new AppError(
      409,
      'Bu mekan gezilerde kullanıldığı için silinemez. Pasif yapabilirsiniz.',
      { code: 'VENUE_IN_USE' },
    );
  }

  await query('DELETE FROM venues WHERE id = $1', [id]);
  return { deleted: true, id };
}
