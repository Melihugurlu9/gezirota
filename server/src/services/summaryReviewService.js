import { TRIP_STATUSES } from '@gezirota/shared/businessRules';
import { computeTripBudget } from '@gezirota/shared/budgetCalculator';
import { formatCurrency, formatDate, formatDurationMinutes } from '@gezirota/shared/locale';
import { validateReviewInput } from '@gezirota/shared/trackingAndSocial';
import { BR10_AVERAGE_EXPLANATION } from '@gezirota/shared/venueValidation';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { toIsoDate } from './tripService.js';

function toPdfAscii(str = '') {
  const map = {
    ç: 'c',
    Ç: 'C',
    ğ: 'g',
    Ğ: 'G',
    ı: 'i',
    İ: 'I',
    ö: 'o',
    Ö: 'O',
    ş: 's',
    Ş: 'S',
    ü: 'u',
    Ü: 'U',
    '—': '-',
    '→': '->',
    '–': '-',
  };
  return String(str)
    .replace(/[çÇğĞıİöÖşŞüÜ—→–]/g, (ch) => map[ch] || ch)
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildSimplePdfBuffer(lines) {
  const pageLines = lines.slice(0, 48);
  const contentOps = ['BT', '/F1 11 Tf', '50 770 Td', '15 TL'];
  for (let i = 0; i < pageLines.length; i += 1) {
    const safe = toPdfAscii(pageLines[i]);
    if (i === 0) {
      contentOps.push(`(${safe}) Tj`);
    } else {
      contentOps.push(`T* (${safe}) Tj`);
    }
  }
  contentOps.push('ET');
  const streamData = contentOps.join('\n');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(streamData, 'utf8')} >> stream\n${streamData}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

/**
 * FR-46: Gezi özeti (yalnızca Tamamlandı durumundaki gezi için).
 */
export async function getTripSummary(tripId, viewerUserId, isOwner) {
  const id = Number(tripId);
  const [tripRes, peopleRes, eventsRes, userReviewsRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query(
      `SELECT tp.*, u.full_name
       FROM trip_people tp
       LEFT JOIN users u ON u.id = tp.user_id
       WHERE tp.trip_id = $1`,
      [id],
    ),
    query(
      `SELECT pe.*, v.name AS venue_name, v.ticket_price_tl
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1
       ORDER BY pe.day_index ASC, pe.event_order ASC`,
      [id],
    ),
    query(
      `SELECT id, venue_id, rating, comment, is_hidden, created_at
       FROM reviews
       WHERE user_id = $1`,
      [viewerUserId],
    ),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.status !== TRIP_STATUSES.COMPLETED) {
    throw new AppError(400, 'Gezi özeti yalnızca Tamamlandı durumundaki geziler için oluşturulur.', {
      code: 'SUMMARY_REQUIRES_COMPLETED',
    });
  }

  const people = peopleRes.rows.map((p) => ({
    id: Number(p.id),
    userId: p.user_id ? Number(p.user_id) : null,
    label: p.role === 'guest' ? p.label : p.full_name,
    fullName: p.full_name || null,
    ageGroup: p.age_group,
    isStudent: Boolean(p.is_student),
    role: p.role,
  }));

  const myReviewsMap = new Map(
    userReviewsRes.rows.map((r) => [
      Number(r.venue_id),
      {
        id: Number(r.id),
        rating: Number(r.rating),
        comment: r.comment,
        isHidden: Boolean(r.is_hidden),
        hiddenLabel: r.is_hidden ? 'Yönetici tarafından gizlendi' : null,
        createdAt: r.created_at,
      },
    ]),
  );

  const visits = [];
  const averageTransitions = [];
  let visitedCount = 0;
  let skippedCount = 0;
  let plannedTotalMinutes = 0;
  let actualTotalMinutes = 0;
  let missingActualCount = 0;
  const visitedForBudget = [];

  let prevVisitName = null;
  for (const ev of eventsRes.rows) {
    if (ev.event_type === 'visit' && ev.venue_id) {
      const plannedMin = Number(ev.visit_minutes || 0);
      plannedTotalMinutes += plannedMin;

      let actualMin = null;
      if (ev.actual_arrival_at && ev.actual_departure_at) {
        actualMin = Math.max(
          0,
          Math.round(
            (new Date(ev.actual_departure_at).getTime() - new Date(ev.actual_arrival_at).getTime()) /
              60000,
          ),
        );
      }

      if (ev.visit_status === 'visited') {
        visitedCount += 1;
        if (actualMin !== null) {
          actualTotalMinutes += actualMin;
        } else {
          missingActualCount += 1;
        }
        visitedForBudget.push({
          eventId: Number(ev.id),
          venueId: Number(ev.venue_id),
          ticketPriceTl: Number(ev.ticket_price_tl || 0),
        });
      } else {
        skippedCount += 1;
      }

      visits.push({
        eventId: Number(ev.id),
        dayIndex: ev.day_index,
        venueId: Number(ev.venue_id),
        venueName: ev.venue_name,
        plannedMinutes: plannedMin,
        actualMinutes: actualMin,
        visitStatus: ev.visit_status === 'visited' ? 'visited' : 'skipped',
        canReview: ev.visit_status === 'visited',
        myReview: myReviewsMap.get(Number(ev.venue_id)) || null,
      });

      prevVisitName = ev.venue_name;
    } else if (ev.event_type === 'transition' && ev.source === 'average') {
      averageTransitions.push({
        dayIndex: ev.day_index,
        fromVenueName: prevVisitName,
        toVenueName: ev.venue_name,
        durationMinutes: Number(ev.duration_minutes || 0),
        explanation: BR10_AVERAGE_EXPLANATION,
      });
    }
  }

  // Harcama: sadece Ziyaret Edildi mekanların FR-30 giriş ücretleri toplamı
  const spending = computeTripBudget({
    days: [{ dayIndex: 1, visits: visitedForBudget }],
    people,
    budgetTl: trip.budget_tl,
    viewerUserId,
    isOwner,
  });

  return {
    trip: {
      id: id,
      name: trip.name,
      city: trip.city,
      startDate: toIsoDate(trip.start_date),
      endDate: toIsoDate(trip.end_date),
      status: trip.status,
    },
    isOwner,
    visits,
    totals: {
      plannedCount: visits.length,
      visitedCount,
      skippedCount,
      plannedTotalMinutes,
      actualTotalMinutes,
      missingActualCount,
    },
    spending: {
      totalSpentTl: spending.totalCostTl,
      mySpentTl: spending.myShareTl,
      personShares: spending.personShares,
    },
    averageTransitions,
  };
}

/**
 * FR-47 & BR-15: Ziyaret edilen mekana puan ve yorum verme / düzenleme.
 */
export async function upsertReview(tripId, userId, { venueId, rating, comment } = {}) {
  const id = Number(tripId);
  const vId = Number(venueId);

  const tripRes = await query('SELECT status FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  if (tripRes.rows[0].status !== TRIP_STATUSES.COMPLETED) {
    throw new AppError(400, 'Puan ve yorum yalnızca Tamamlandı durumundaki gezide verilebilir.', {
      code: 'TRIP_NOT_COMPLETED',
    });
  }

  const visitedRes = await query(
    `SELECT 1 FROM plan_events
     WHERE trip_id = $1 AND venue_id = $2 AND event_type = 'visit' AND visit_status = 'visited'
     LIMIT 1`,
    [id, vId],
  );
  if (visitedRes.rowCount === 0) {
    throw new AppError(400, 'Yalnızca bu gezide ziyaret edilmiş mekanlara puan ve yorum verebilirsiniz.', {
      code: 'VENUE_NOT_VISITED',
    });
  }

  const validation = validateReviewInput({ rating, comment });
  if (!validation.valid) {
    throw new AppError(400, 'Lütfen puan ve yorum bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;
  const current = now();

  const res = await query(
    `INSERT INTO reviews (user_id, venue_id, trip_id, rating, comment, is_hidden, created_at)
     VALUES ($1, $2, $3, $4, $5, FALSE, $6)
     ON CONFLICT (user_id, venue_id)
     DO UPDATE SET
       trip_id = EXCLUDED.trip_id,
       rating = EXCLUDED.rating,
       comment = EXCLUDED.comment,
       created_at = EXCLUDED.created_at
     RETURNING id, user_id, venue_id, trip_id, rating, comment, is_hidden, created_at`,
    [userId, vId, id, s.rating, s.comment, current],
  );

  const row = res.rows[0];
  return {
    review: {
      id: Number(row.id),
      venueId: Number(row.venue_id),
      rating: Number(row.rating),
      comment: row.comment,
      isHidden: Boolean(row.is_hidden),
      createdAt: row.created_at,
    },
  };
}

/**
 * FR-47.3: Kullanıcının kendi yorumunu silmesi.
 */
export async function deleteReview(userId, reviewId) {
  const rId = Number(reviewId);
  const existing = await query('SELECT id, user_id FROM reviews WHERE id = $1', [rId]);
  if (existing.rowCount === 0) {
    throw new AppError(404, 'Yorum bulunamadı.', { code: 'REVIEW_NOT_FOUND' });
  }
  if (Number(existing.rows[0].user_id) !== Number(userId)) {
    throw new AppError(403, 'Yalnızca kendi yorumunuzu silebilirsiniz.', { code: 'FORBIDDEN' });
  }
  await query('DELETE FROM reviews WHERE id = $1', [rId]);
  return { deleted: true, id: rId };
}

/**
 * FR-48: Yönetici yorum denetimi (listeleme + gizleme/geri açma).
 */
export async function listAdminReviews({ venueId = null } = {}) {
  const params = [];
  let whereSql = '';
  if (venueId) {
    params.push(Number(venueId));
    whereSql = 'WHERE r.venue_id = $1';
  }

  const res = await query(
    `SELECT r.id, r.user_id, r.venue_id, r.rating, r.comment, r.is_hidden, r.created_at,
            u.full_name AS author_name, v.name AS venue_name, v.city AS venue_city
     FROM reviews r
     INNER JOIN users u ON u.id = r.user_id
     INNER JOIN venues v ON v.id = r.venue_id
     ${whereSql}
     ORDER BY r.created_at DESC, r.id DESC`,
    params,
  );

  return {
    reviews: res.rows.map((r) => ({
      id: Number(r.id),
      venueId: Number(r.venue_id),
      venueName: r.venue_name,
      venueCity: r.venue_city,
      authorName: r.author_name,
      rating: Number(r.rating),
      comment: r.comment,
      isHidden: Boolean(r.is_hidden),
      createdAt: r.created_at,
    })),
  };
}

export async function setReviewHidden(reviewId, isHidden) {
  const rId = Number(reviewId);
  if (typeof isHidden !== 'boolean') {
    throw new AppError(400, 'Geçersiz gizleme parametresi.', { code: 'INVALID_IS_HIDDEN' });
  }

  const res = await query(
    `UPDATE reviews SET is_hidden = $1 WHERE id = $2
     RETURNING id, venue_id, rating, comment, is_hidden, created_at`,
    [isHidden, rId],
  );
  if (res.rowCount === 0) {
    throw new AppError(404, 'Yorum bulunamadı.', { code: 'REVIEW_NOT_FOUND' });
  }
  return {
    review: {
      id: Number(res.rows[0].id),
      venueId: Number(res.rows[0].venue_id),
      isHidden: Boolean(res.rows[0].is_hidden),
    },
  };
}

/**
 * FR-49 (Bonus): Gezi özetini PDF olarak indirme (GeziRota_<gezi-adi>_ozet.pdf).
 */
export async function generateTripSummaryPdf(tripId, viewerUserId, isOwner) {
  const summary = await getTripSummary(tripId, viewerUserId, isOwner);
  const lines = [
    `GeziRota - Gezi Ozeti`,
    `Gezi: ${summary.trip.name} (${summary.trip.city})`,
    `Tarih: ${formatDate(summary.trip.startDate)} - ${formatDate(summary.trip.endDate)}`,
    `------------------------------------------------------------`,
    `Planlanan Ziyaret: ${summary.totals.plannedCount} | Ziyaret Edilen: ${summary.totals.visitedCount} | Atlanan: ${summary.totals.skippedCount}`,
    `Planlanan Sure: ${formatDurationMinutes(summary.totals.plannedTotalMinutes)} | Gerceklesen Sure: ${formatDurationMinutes(summary.totals.actualTotalMinutes)}`,
    `Toplam Harcama (Giris Ucretleri): ${formatCurrency(summary.spending.totalSpentTl)}`,
    `------------------------------------------------------------`,
    `Ziyaretler:`,
  ];

  for (const v of summary.visits) {
    const statusText = v.visitStatus === 'visited' ? 'Ziyaret Edildi' : 'Atlandi';
    const actualText = v.actualMinutes !== null ? formatDurationMinutes(v.actualMinutes) : '-';
    lines.push(
      `Gun ${v.dayIndex} | ${v.venueName} | Plan: ${formatDurationMinutes(v.plannedMinutes)} | Gercek: ${actualText} | ${statusText}`,
    );
  }

  const safeSlug = toPdfAscii(summary.trip.name)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'gezi';
  const filename = `GeziRota_${safeSlug}_ozet.pdf`;

  return {
    filename,
    buffer: buildSimplePdfBuffer(lines),
  };
}
