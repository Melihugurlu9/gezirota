import crypto from 'node:crypto';
import {
  BUSINESS_RULES,
  CITIES,
  SYSTEM_LIMITS,
  TRANSPORT_MODES,
  TRIP_STATUSES,
  TRIP_VISIBILITIES,
} from '@gezirota/shared/businessRules';
import { toIstanbulDateKey } from '@gezirota/shared/locale';
import { NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { ceilHoursFromMs, ceilMinutesFromSeconds } from '@gezirota/shared/rounding';
import {
  validateChatMessage,
  validateJoinRequestInput,
  validateMeetingPointInput,
} from '@gezirota/shared/trackingAndSocial';
import { env } from '../config/env.js';
import { query, withTransaction } from '../db/pool.js';
import { emitToTrip } from '../realtime/socketServer.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { createNotification } from './notificationService.js';
import { fetchOrsDirections } from './orsClient.js';
import { checkAndConsumeOrsQuota } from './transportService.js';
import { addVenueToTripList, toIsoDate } from './tripService.js';

const DAY_COLORS = ['#0f766e', '#2563eb', '#d97706', '#9333ea', '#dc2626', '#059669', '#db2777'];

function generateShareCode() {
  // 18 byte = 24 karakter base64url (>= 22 karakter, tahmin edilemez – FR-36.3)
  return crypto.randomBytes(18).toString('base64url');
}

function getInitials(fullName = '') {
  return fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
}

/**
 * FR-36: Görünürlük ayarını değiştirme ve paylaşım bağlantısını yenileme.
 */
export async function updateTripVisibility(tripId, { visibility, regenerateCode = false } = {}) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  const validVisibilities = Object.values(TRIP_VISIBILITIES);
  if (visibility !== undefined && !validVisibilities.includes(visibility)) {
    throw new AppError(400, 'Geçersiz görünürlük ayarı.', { code: 'INVALID_VISIBILITY' });
  }

  const nextVisibility = visibility ?? trip.visibility;
  if (nextVisibility === TRIP_VISIBILITIES.PUBLIC && !env.features.discover) {
    throw new AppError(400, 'Keşfet özelliği şu an devre dışıdır.', { code: 'DISCOVER_DISABLED' });
  }

  // BR-16: Özel dışındaki seçenekler sadece Planlandı durumunda seçilebilir
  if (nextVisibility !== TRIP_VISIBILITIES.PRIVATE && trip.status !== TRIP_STATUSES.PLANNED) {
    throw new AppError(400, 'Görünürlük yalnızca Planlandı durumundaki gezide Özel dışına alınabilir.', {
      code: 'VISIBILITY_REQUIRES_PLANNED',
    });
  }

  let nextShareCode = trip.share_code;
  if (nextVisibility === TRIP_VISIBILITIES.PRIVATE) {
    nextShareCode = null;
  } else if (!nextShareCode || regenerateCode) {
    nextShareCode = generateShareCode();
  }

  const updated = await query(
    `UPDATE trips
     SET visibility = $1, share_code = $2
     WHERE id = $3
     RETURNING id, visibility, share_code`,
    [nextVisibility, nextShareCode, id],
  );

  return {
    tripId: Number(updated.rows[0].id),
    visibility: updated.rows[0].visibility,
    shareCode: updated.rows[0].share_code,
  };
}

/**
 * FR-37: Keşfet sayfası (Herkese açık, Planlandı, boş yeri olan, kullanıcının sahip/üye olmadığı geziler).
 */
export async function listDiscoverTrips(userId, { city = '', startDate = '', endDate = '' } = {}) {
  if (city && !CITIES.includes(city)) {
    throw new AppError(400, 'Geçerli bir şehir seçin.', { code: 'INVALID_CITY' });
  }

  const params = [userId, BUSINESS_RULES.BR13_MAX_PEOPLE];
  const conditions = [
    `t.visibility = 'public'`,
    `t.status = 'planned'`,
    `t.owner_id <> $1`,
    `NOT EXISTS (SELECT 1 FROM trip_people tp WHERE tp.trip_id = t.id AND tp.user_id = $1)`,
    `(SELECT COUNT(*)::int FROM trip_people tp2 WHERE tp2.trip_id = t.id) < $2`,
  ];

  if (city) {
    params.push(city);
    conditions.push(`t.city = $${params.length}`);
  }
  if (startDate) {
    params.push(startDate);
    conditions.push(`t.start_date >= $${params.length}::date`);
  }
  if (endDate) {
    params.push(endDate);
    conditions.push(`t.start_date <= $${params.length}::date`);
  }

  const res = await query(
    `SELECT
       t.id, t.name, t.city, t.start_date, t.end_date,
       u.full_name AS owner_name,
       (SELECT COUNT(*)::int FROM trip_people tp WHERE tp.trip_id = t.id) AS people_count
     FROM trips t
     INNER JOIN users u ON u.id = t.owner_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.start_date ASC`,
    params,
  );

  return {
    trips: res.rows.map((r) => ({
      tripId: Number(r.id),
      name: r.name,
      city: r.city,
      startDate: toIsoDate(r.start_date),
      endDate: toIsoDate(r.end_date),
      ownerName: r.owner_name,
      peopleCount: Number(r.people_count),
      availableSpots: Math.max(0, BUSINESS_RULES.BR13_MAX_PEOPLE - Number(r.people_count)),
    })),
  };
}

async function computeCooldownRemainingMs(tripId, userId, current) {
  const [rejRes, remRes] = await Promise.all([
    query(
      `SELECT decided_at FROM join_requests
       WHERE trip_id = $1 AND sender_id = $2 AND status = 'rejected' AND decided_at IS NOT NULL
       ORDER BY decided_at DESC LIMIT 1`,
      [tripId, userId],
    ),
    query(
      `SELECT removed_at FROM trip_member_removals
       WHERE trip_id = $1 AND user_id = $2
       ORDER BY removed_at DESC LIMIT 1`,
      [tripId, userId],
    ),
  ]);

  let latestMs = 0;
  if (rejRes.rowCount > 0) {
    latestMs = Math.max(latestMs, new Date(rejRes.rows[0].decided_at).getTime());
  }
  if (remRes.rowCount > 0) {
    latestMs = Math.max(latestMs, new Date(remRes.rows[0].removed_at).getTime());
  }
  if (!latestMs) return 0;

  const elapsed = current.getTime() - latestMs;
  const remaining = BUSINESS_RULES.BR17_REAPPLY_COOLDOWN_MS - elapsed;
  return remaining > 0 ? remaining : 0;
}

/**
 * FR-38 & NFR-19: Gezi Önizlemesi
 * Önemli: NFR-19 gereği "Görünmez" listedeki hiçbir bilgi (saat, geçiş, maliyet, bütçe, kişi bilgileri, sohbet, konum)
 * ne ekranda ne de API yanıtında kesinlikle yer almaz!
 */
export async function getTripPreview(userId, { shareCode = null, tripId = null } = {}) {
  let tripRes;
  if (shareCode) {
    tripRes = await query(
      `SELECT t.id, t.owner_id, t.name, t.city, t.start_date, t.end_date,
              t.transport_mode, t.status, t.visibility, u.full_name AS owner_name
       FROM trips t
       INNER JOIN users u ON u.id = t.owner_id
       WHERE t.share_code = $1 AND t.visibility <> 'private'`,
      [String(shareCode)],
    );
    if (tripRes.rowCount === 0) {
      throw new AppError(404, 'Bu bağlantı artık geçerli değil.', { code: 'INVALID_SHARE_LINK' });
    }
  } else {
    const parsedId = Number(tripId);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
    }
    tripRes = await query(
      `SELECT t.id, t.owner_id, t.name, t.city, t.start_date, t.end_date,
              t.transport_mode, t.status, t.visibility, u.full_name AS owner_name
       FROM trips t
       INNER JOIN users u ON u.id = t.owner_id
       WHERE t.id = $1`,
      [parsedId],
    );
    if (tripRes.rowCount === 0) {
      throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
    }
  }

  const trip = tripRes.rows[0];
  const tId = Number(trip.id);

  const [peopleRes, daysRes, eventsRes, pendingRes] = await Promise.all([
    query('SELECT user_id FROM trip_people WHERE trip_id = $1', [tId]),
    query('SELECT day_index, trip_date FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [
      tId,
    ]),
    query(
      `SELECT pe.day_index, v.name AS venue_name
       FROM plan_events pe
       INNER JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1 AND pe.event_type = 'visit'
       ORDER BY pe.day_index ASC, pe.event_order ASC`,
      [tId],
    ),
    query(
      `SELECT id FROM join_requests
       WHERE trip_id = $1 AND sender_id = $2 AND status = 'pending'
       LIMIT 1`,
      [tId, userId],
    ),
  ]);

  const isMemberOrOwner =
    Number(trip.owner_id) === Number(userId) ||
    peopleRes.rows.some((r) => r.user_id !== null && Number(r.user_id) === Number(userId));

  // Keşfet/ID erişiminde özel veya sadece bağlantılı geziye kodsuz erişim engellenir (AC-13.6)
  if (!shareCode && !isMemberOrOwner && trip.visibility !== TRIP_VISIBILITIES.PUBLIC) {
    throw new AppError(403, 'Bu gezi önizlemesine erişim yetkiniz bulunmuyor.', {
      code: 'FORBIDDEN',
    });
  }

  const peopleCount = peopleRes.rowCount;
  const availableSpots = Math.max(0, BUSINESS_RULES.BR13_MAX_PEOPLE - peopleCount);
  const current = now();
  const cooldownMs = await computeCooldownRemainingMs(tId, userId, current);

  let actionState = 'can_request';
  let pendingRequestId = null;
  let cooldownHoursRemaining = null;

  if (isMemberOrOwner) {
    actionState = 'already_member';
  } else if (trip.status === TRIP_STATUSES.DRAFT) {
    actionState = 'draft_editing';
  } else if (trip.status !== TRIP_STATUSES.PLANNED) {
    actionState = 'closed';
  } else if (pendingRes.rowCount > 0) {
    actionState = 'pending_request';
    pendingRequestId = Number(pendingRes.rows[0].id);
  } else if (cooldownMs > 0) {
    actionState = 'cooldown';
    cooldownHoursRemaining = ceilHoursFromMs(cooldownMs);
  } else if (availableSpots <= 0) {
    actionState = 'full';
  }

  const venuesByDay = new Map();
  for (const row of eventsRes.rows) {
    if (!venuesByDay.has(row.day_index)) venuesByDay.set(row.day_index, []);
    venuesByDay.get(row.day_index).push(row.venue_name);
  }

  // NFR-19: Sadece izin verilen beyaz liste alanları döndürülür
  return {
    tripId: tId,
    name: trip.name,
    city: trip.city,
    startDate: toIsoDate(trip.start_date),
    endDate: toIsoDate(trip.end_date),
    transportMode: trip.transport_mode,
    ownerName: trip.owner_name,
    peopleCount,
    availableSpots,
    status: trip.status,
    days: daysRes.rows.map((d) => ({
      dayIndex: d.day_index,
      date: toIsoDate(d.trip_date),
      venues: venuesByDay.get(d.day_index) || [],
    })),
    actionState,
    pendingRequestId,
    cooldownHoursRemaining,
  };
}

/**
 * FR-39 & BR-17 / RR-09: Katılma isteği gönderme.
 */
export async function createJoinRequest(userId, { tripId, shareCode, ageGroup, isStudent, note }) {
  const validation = validateJoinRequestInput({ ageGroup, isStudent, note });
  if (!validation.valid) {
    throw new AppError(400, 'Katılma isteği bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (trip.visibility === TRIP_VISIBILITIES.PRIVATE) {
    throw new AppError(403, 'Özel geziye katılma isteği gönderilemez.', { code: 'PRIVATE_TRIP' });
  }
  if (trip.visibility === TRIP_VISIBILITIES.LINK) {
    if (!shareCode || shareCode !== trip.share_code) {
      throw new AppError(403, 'Geçerli paylaşım bağlantısı olmadan istek gönderilemez.', {
        code: 'INVALID_SHARE_CODE',
      });
    }
  }

  if (trip.status !== TRIP_STATUSES.PLANNED) {
    throw new AppError(400, 'Yalnızca Planlandı durumundaki geziye katılma isteği gönderilebilir.', {
      code: 'TRIP_NOT_PLANNED',
    });
  }

  const [peopleRes, pendingRes] = await Promise.all([
    query('SELECT user_id FROM trip_people WHERE trip_id = $1', [id]),
    query(
      `SELECT id FROM join_requests WHERE trip_id = $1 AND sender_id = $2 AND status = 'pending'`,
      [id, userId],
    ),
  ]);

  if (
    Number(trip.owner_id) === Number(userId) ||
    peopleRes.rows.some((r) => r.user_id !== null && Number(r.user_id) === Number(userId))
  ) {
    throw new AppError(400, 'Bu gezinin zaten sahibi veya üyesisiniz.', { code: 'ALREADY_MEMBER' });
  }

  if (pendingRes.rowCount > 0) {
    throw new AppError(400, 'Bu gezi için zaten bekleyen bir isteğiniz var.', {
      code: 'REQUEST_ALREADY_PENDING',
    });
  }

  if (peopleRes.rowCount >= BUSINESS_RULES.BR13_MAX_PEOPLE) {
    throw new AppError(400, 'Gezi dolu.', { code: 'TRIP_FULL' });
  }

  const current = now();
  const cooldownMs = await computeCooldownRemainingMs(id, userId, current);
  if (cooldownMs > 0) {
    const hours = ceilHoursFromMs(cooldownMs);
    throw new AppError(400, `Yeniden istek için ${hours} saat kaldı.`, {
      code: 'REAPPLY_COOLDOWN',
    });
  }

  const ins = await query(
    `INSERT INTO join_requests (trip_id, sender_id, age_group, is_student, note, status, created_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)
     RETURNING *`,
    [
      id,
      userId,
      validation.sanitized.ageGroup,
      validation.sanitized.isStudent,
      validation.sanitized.note,
      current,
    ],
  );

  const userRes = await query('SELECT full_name FROM users WHERE id = $1', [userId]);
  const senderName = userRes.rows[0]?.full_name || 'Bir gezgin';

  await createNotification({
    userId: Number(trip.owner_id),
    type: NOTIFICATION_TYPES.JOIN_REQUEST_RECEIVED,
    message: `${senderName}, "${trip.name}" gezisine katılma isteği gönderdi.`,
    link: `/gezilerim/${id}/grup`,
    tripId: id,
  });

  return {
    request: {
      id: Number(ins.rows[0].id),
      tripId: id,
      status: ins.rows[0].status,
      createdAt: ins.rows[0].created_at,
    },
  };
}

/**
 * FR-39.4: Bekleyen katılma isteğini geri çekme.
 */
export async function withdrawJoinRequest(userId, requestId) {
  const reqId = Number(requestId);
  const existing = await query('SELECT * FROM join_requests WHERE id = $1', [reqId]);
  if (existing.rowCount === 0) {
    throw new AppError(404, 'Katılma isteği bulunamadı.', { code: 'REQUEST_NOT_FOUND' });
  }
  const row = existing.rows[0];
  if (Number(row.sender_id) !== Number(userId)) {
    throw new AppError(403, 'Bu işlem için yetkiniz bulunmuyor.', { code: 'FORBIDDEN' });
  }
  if (row.status !== 'pending') {
    throw new AppError(400, 'Yalnızca Beklemede durumundaki istek geri çekilebilir.', {
      code: 'INVALID_REQUEST_STATUS',
    });
  }

  await query(
    `UPDATE join_requests SET status = 'withdrawn', decided_at = $1 WHERE id = $2`,
    [now(), reqId],
  );

  return { id: reqId, status: 'withdrawn' };
}

/**
 * FR-40 & NFR-15: Katılma isteğine karar verme (Atomik onay ve kişi sayısı kontrolü).
 */
export async function decideJoinRequest(tripId, ownerId, requestId, { decision, rejectionReason } = {}) {
  const id = Number(tripId);
  const reqId = Number(requestId);
  if (!['accept', 'reject'].includes(decision)) {
    throw new AppError(400, 'Geçersiz karar türü.', { code: 'INVALID_DECISION' });
  }

  const trimmedReason = typeof rejectionReason === 'string' ? rejectionReason.trim() : '';
  if (trimmedReason.length > BUSINESS_RULES.BR17_REJECTION_REASON_MAX_LENGTH) {
    throw new AppError(400, 'Ret gerekçesi en fazla 200 karakter olabilir.', {
      code: 'REASON_TOO_LONG',
    });
  }

  const current = now();
  const txResult = await withTransaction(async (client) => {
    // NFR-15: Aynı anda onaylanan iki istek kişi sayısını 6'nın üzerine çıkaramaz
    const tripRes = await client.query(
      'SELECT id, name, owner_id, status FROM trips WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (tripRes.rowCount === 0) {
      throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
    }
    const trip = tripRes.rows[0];

    const reqRes = await client.query(
      `SELECT jr.*, u.full_name AS sender_name
       FROM join_requests jr
       INNER JOIN users u ON u.id = jr.sender_id
       WHERE jr.id = $1 AND jr.trip_id = $2
       FOR UPDATE`,
      [reqId, id],
    );
    if (reqRes.rowCount === 0) {
      throw new AppError(404, 'Katılma isteği bulunamadı.', { code: 'REQUEST_NOT_FOUND' });
    }
    const joinReq = reqRes.rows[0];

    if (joinReq.status !== 'pending') {
      throw new AppError(400, 'Bu istek zaten sonuçlandırılmış.', { code: 'REQUEST_NOT_PENDING' });
    }

    if (decision === 'accept') {
      if (trip.status !== TRIP_STATUSES.PLANNED) {
        throw new AppError(400, 'Gezi Planlandı durumunda olmadığı için onaylanamaz.', {
          code: 'TRIP_NOT_PLANNED',
        });
      }
      const peopleCountRes = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM trip_people WHERE trip_id = $1',
        [id],
      );
      if (peopleCountRes.rows[0].cnt >= BUSINESS_RULES.BR13_MAX_PEOPLE) {
        throw new AppError(409, 'Gezi dolu.', { code: 'TRIP_FULL' });
      }

      await client.query(
        `UPDATE join_requests SET status = 'accepted', decided_at = $1 WHERE id = $2`,
        [current, reqId],
      );

      await client.query(
        `INSERT INTO trip_people (trip_id, user_id, age_group, is_student, role)
         VALUES ($1, $2, $3, $4, 'member')`,
        [id, joinReq.sender_id, joinReq.age_group, joinReq.is_student],
      );

      const sysBody = `${joinReq.sender_name} geziye katıldı.`;
      const msgIns = await client.query(
        `INSERT INTO trip_messages (trip_id, sender_id, body, created_at)
         VALUES ($1, NULL, $2, $3)
         RETURNING id, body, created_at`,
        [id, sysBody, current],
      );

      return {
        decision: 'accepted',
        tripName: trip.name,
        senderId: Number(joinReq.sender_id),
        systemMessage: {
          id: Number(msgIns.rows[0].id),
          senderId: null,
          senderName: 'Sistem',
          body: msgIns.rows[0].body,
          createdAt: msgIns.rows[0].created_at,
        },
      };
    }

    await client.query(
      `UPDATE join_requests
       SET status = 'rejected', rejection_reason = $1, decided_at = $2
       WHERE id = $3`,
      [trimmedReason || null, current, reqId],
    );

    return {
      decision: 'rejected',
      tripName: trip.name,
      senderId: Number(joinReq.sender_id),
      rejectionReason: trimmedReason || null,
    };
  });

  if (txResult.decision === 'accepted') {
    if (env.features.chat && txResult.systemMessage) {
      emitToTrip(id, 'chat:message', txResult.systemMessage);
    }
    await createNotification({
      userId: txResult.senderId,
      type: NOTIFICATION_TYPES.JOIN_REQUEST_DECIDED,
      message: `"${txResult.tripName}" gezisine katılma isteğiniz onaylandı.`,
      link: `/gezilerim/${id}/plan`,
      tripId: id,
    });
  } else {
    const reasonSuffix = txResult.rejectionReason ? ` Gerekçe: ${txResult.rejectionReason}` : '';
    await createNotification({
      userId: txResult.senderId,
      type: NOTIFICATION_TYPES.JOIN_REQUEST_DECIDED,
      message: `"${txResult.tripName}" gezisine katılma isteğiniz reddedildi.${reasonSuffix}`,
      link: '/profil',
      tripId: id,
    });
  }

  return getTripGroupDetails(id, ownerId, true);
}

/**
 * FR-41.1: Gezi üyesinin geziden ayrılması.
 */
export async function leaveTrip(tripId, userId) {
  const id = Number(tripId);
  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (![TRIP_STATUSES.PLANNED, TRIP_STATUSES.IN_PROGRESS].includes(trip.status)) {
    throw new AppError(400, 'Yalnızca Planlandı veya Devam Ediyor durumundaki geziden ayrılabilirsiniz.', {
      code: 'INVALID_STATUS',
    });
  }

  const current = now();
  const userRes = await query('SELECT full_name FROM users WHERE id = $1', [userId]);
  const memberName = userRes.rows[0]?.full_name || 'Bir üye';
  let sysMessage = null;

  await withTransaction(async (client) => {
    const delRes = await client.query(
      `DELETE FROM trip_people WHERE trip_id = $1 AND user_id = $2 AND role = 'member'`,
      [id, userId],
    );
    if (delRes.rowCount === 0) {
      throw new AppError(403, 'Bu gezinin üyesi değilsiniz.', { code: 'NOT_MEMBER' });
    }

    // RR-17 / FR-41.3: Konumu hemen gizlenir ve 5 dk içinde silinir
    await client.query(
      `UPDATE trip_locations SET is_sharing = FALSE, hidden_at = $3
       WHERE trip_id = $1 AND user_id = $2`,
      [id, userId, current],
    );

    const msgIns = await client.query(
      `INSERT INTO trip_messages (trip_id, sender_id, body, created_at)
       VALUES ($1, NULL, $2, $3)
       RETURNING id, body, created_at`,
      [id, `${memberName} geziden ayrıldı.`, current],
    );
    sysMessage = {
      id: Number(msgIns.rows[0].id),
      senderId: null,
      senderName: 'Sistem',
      body: msgIns.rows[0].body,
      createdAt: msgIns.rows[0].created_at,
    };
  });

  if (env.features.chat && sysMessage) {
    emitToTrip(id, 'chat:message', sysMessage);
  }
  emitToTrip(id, 'location:update', { userId, isSharing: false });

  await createNotification({
    userId: Number(trip.owner_id),
    type: NOTIFICATION_TYPES.MEMBER_LEFT_TRIP,
    message: `${memberName}, "${trip.name}" gezisinden ayrıldı.`,
    link: `/gezilerim/${id}/grup`,
    tripId: id,
  });

  return { left: true, tripId: id };
}

/**
 * FR-41.2: Gezi sahibinin bir üyeyi çıkarması.
 */
export async function removeMember(tripId, ownerId, memberUserId) {
  const id = Number(tripId);
  const targetUserId = Number(memberUserId);

  const tripRes = await query('SELECT * FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  if (![TRIP_STATUSES.PLANNED, TRIP_STATUSES.IN_PROGRESS].includes(trip.status)) {
    throw new AppError(400, 'Üye yalnızca Planlandı veya Devam Ediyor durumundaki geziden çıkarılabilir.', {
      code: 'INVALID_STATUS',
    });
  }

  const current = now();
  const userRes = await query('SELECT full_name FROM users WHERE id = $1', [targetUserId]);
  const memberName = userRes.rows[0]?.full_name || 'Üye';
  let sysMessage = null;

  await withTransaction(async (client) => {
    const delRes = await client.query(
      `DELETE FROM trip_people WHERE trip_id = $1 AND user_id = $2 AND role = 'member'`,
      [id, targetUserId],
    );
    if (delRes.rowCount === 0) {
      throw new AppError(404, 'Üye bu gezide bulunamadı.', { code: 'MEMBER_NOT_FOUND' });
    }

    // RR-09 / BR-17: 24 saat yeniden istek engeli kaydı
    await client.query(
      `INSERT INTO trip_member_removals (trip_id, user_id, removed_at) VALUES ($1, $2, $3)`,
      [id, targetUserId, current],
    );

    // RR-17 / FR-41.3: Konum hemen gizlenir
    await client.query(
      `UPDATE trip_locations SET is_sharing = FALSE, hidden_at = $3
       WHERE trip_id = $1 AND user_id = $2`,
      [id, targetUserId, current],
    );

    const msgIns = await client.query(
      `INSERT INTO trip_messages (trip_id, sender_id, body, created_at)
       VALUES ($1, NULL, $2, $3)
       RETURNING id, body, created_at`,
      [id, `${memberName} geziden çıkarıldı.`, current],
    );
    sysMessage = {
      id: Number(msgIns.rows[0].id),
      senderId: null,
      senderName: 'Sistem',
      body: msgIns.rows[0].body,
      createdAt: msgIns.rows[0].created_at,
    };
  });

  if (env.features.chat && sysMessage) {
    emitToTrip(id, 'chat:message', sysMessage);
  }
  emitToTrip(id, 'location:update', { userId: targetUserId, isSharing: false });

  await createNotification({
    userId: targetUserId,
    type: NOTIFICATION_TYPES.REMOVED_FROM_TRIP,
    message: `"${trip.name}" gezisinden çıkarıldınız.`,
    link: '/gezilerim',
    tripId: id,
  });

  return getTripGroupDetails(id, ownerId, true);
}

/**
 * G8 Grup Ekranı verisi.
 */
export async function getTripGroupDetails(tripId, viewerUserId, isOwner) {
  const id = Number(tripId);
  const [tripRes, peopleRes, requestsRes, suggestionsRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query(
      `SELECT tp.*, u.full_name
       FROM trip_people tp
       LEFT JOIN users u ON u.id = tp.user_id
       WHERE tp.trip_id = $1
       ORDER BY CASE tp.role WHEN 'owner' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, tp.id ASC`,
      [id],
    ),
    isOwner
      ? query(
          `SELECT jr.*, u.full_name AS sender_name
           FROM join_requests jr
           INNER JOIN users u ON u.id = jr.sender_id
           WHERE jr.trip_id = $1 AND jr.status = 'pending'
           ORDER BY jr.created_at ASC`,
          [id],
        )
      : Promise.resolve({ rows: [] }),
    query(
      `SELECT tvs.*, u.full_name AS user_name, v.name AS venue_name, v.category AS venue_category
       FROM trip_venue_suggestions tvs
       INNER JOIN users u ON u.id = tvs.user_id
       INNER JOIN venues v ON v.id = tvs.venue_id
       WHERE tvs.trip_id = $1
       ORDER BY tvs.created_at DESC`,
      [id],
    ),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  return {
    trip: {
      id: id,
      name: trip.name,
      city: trip.city,
      status: trip.status,
      visibility: trip.visibility,
      shareCode: isOwner ? trip.share_code : null,
      peopleCount: peopleRes.rowCount,
      maxPeople: BUSINESS_RULES.BR13_MAX_PEOPLE,
    },
    isOwner,
    members: peopleRes.rows
      .filter((p) => p.role !== 'guest' || isOwner)
      .map((p) => ({
        id: Number(p.id),
        userId: p.user_id ? Number(p.user_id) : null,
        name: p.role === 'guest' ? p.label : p.full_name,
        role: p.role,
        ageGroup: isOwner || Number(p.user_id) === Number(viewerUserId) ? p.age_group : null,
        isStudent: isOwner || Number(p.user_id) === Number(viewerUserId) ? Boolean(p.is_student) : null,
      })),
    pendingRequests: requestsRes.rows.map((r) => ({
      id: Number(r.id),
      senderId: Number(r.sender_id),
      senderName: r.sender_name,
      ageGroup: r.age_group,
      isStudent: Boolean(r.is_student),
      note: r.note,
      createdAt: r.created_at,
    })),
    suggestions: suggestionsRes.rows.map((s) => ({
      id: Number(s.id),
      userId: Number(s.user_id),
      userName: s.user_name,
      venueId: Number(s.venue_id),
      venueName: s.venue_name,
      venueCategory: s.venue_category,
      status: s.status,
      createdAt: s.created_at,
    })),
  };
}

/**
 * FR-42 & NFR-08 / RR-17: Konum paylaşımını açma/güncelleme/kapatma.
 */
export async function updateLocation(tripId, userId, { isSharing, latitude, longitude, accuracy, measuredAt } = {}) {
  const id = Number(tripId);
  const tripRes = await query('SELECT status FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });

  const current = now();

  if (isSharing === false) {
    // Kapatılınca anında gizlenir, 5 dk içinde kalıcı silinir (RR-17)
    await query(
      `UPDATE trip_locations
       SET is_sharing = FALSE, hidden_at = $1, updated_at = $1
       WHERE trip_id = $2 AND user_id = $3`,
      [current, id, userId],
    );
    emitToTrip(id, 'location:update', { userId, isSharing: false });
    return listTripLocations(id, userId);
  }

  if (tripRes.rows[0].status !== TRIP_STATUSES.IN_PROGRESS) {
    throw new AppError(400, 'Konum paylaşımı yalnızca Devam Ediyor durumundaki gezide açılabilir.', {
      code: 'LOCATION_REQUIRES_IN_PROGRESS',
    });
  }

  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new AppError(400, 'Geçerli konum koordinatları gereklidir.', { code: 'INVALID_COORDS' });
  }

  const measuredDate = measuredAt ? new Date(measuredAt) : current;
  const validMeasuredAt = Number.isNaN(measuredDate.getTime()) ? current : measuredDate;

  await query(
    `INSERT INTO trip_locations (trip_id, user_id, latitude, longitude, accuracy, measured_at, is_sharing, hidden_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE, NULL, $7)
     ON CONFLICT (trip_id, user_id)
     DO UPDATE SET
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       accuracy = EXCLUDED.accuracy,
       measured_at = EXCLUDED.measured_at,
       is_sharing = TRUE,
       hidden_at = NULL,
       updated_at = EXCLUDED.updated_at`,
    [id, userId, lat, lng, Number.isFinite(Number(accuracy)) ? Number(accuracy) : null, validMeasuredAt, current],
  );

  const data = await listTripLocations(id, userId);
  emitToTrip(id, 'location:update', { userId, isSharing: true, locations: data.locations });
  return data;
}

/**
 * FR-42.5: Paylaşımı açık üyelerin son konumlarını listeler (30 dk eski gösterilmez, 5 dk eski soluk).
 */
export async function listTripLocations(tripId, viewerUserId) {
  const id = Number(tripId);
  const current = now();
  const hideCutoff = new Date(
    current.getTime() - BUSINESS_RULES.BR18_LOCATION_HIDE_MINUTES * 60 * 1000,
  );

  const res = await query(
    `SELECT tl.*, u.full_name
     FROM trip_locations tl
     INNER JOIN users u ON u.id = tl.user_id
     WHERE tl.trip_id = $1
       AND tl.is_sharing = TRUE
       AND tl.hidden_at IS NULL
       AND tl.measured_at >= $2
     ORDER BY tl.updated_at DESC`,
    [id, hideCutoff],
  );

  const locations = res.rows.map((r) => {
    const minutesAgo = Math.max(
      0,
      Math.floor((current.getTime() - new Date(r.measured_at).getTime()) / 60000),
    );
    return {
      userId: Number(r.user_id),
      fullName: r.full_name,
      initials: getInitials(r.full_name),
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      accuracy: r.accuracy !== null ? Number(r.accuracy) : null,
      measuredAt: r.measured_at,
      minutesAgo,
      isStale: minutesAgo > BUSINESS_RULES.BR18_LOCATION_STALE_DIM_MINUTES,
      isSelf: Number(r.user_id) === Number(viewerUserId),
    };
  });

  return {
    locations,
    mySharingEnabled: locations.some((l) => l.isSelf),
  };
}

/**
 * RR-17 & NFR-08: Gizlenen/kapatılan/biten konum ve buluşma noktalarını en geç 5 dk içinde kalıcı siler.
 */
export async function purgeHiddenLocations() {
  const cutoff = new Date(
    now().getTime() - BUSINESS_RULES.BR18_LOCATION_DELETE_MAX_MINUTES * 60 * 1000,
  );
  const [locRes, mpRes] = await Promise.all([
    query('DELETE FROM trip_locations WHERE hidden_at IS NOT NULL AND hidden_at <= $1', [cutoff]),
    query('DELETE FROM trip_meeting_points WHERE hidden_at IS NOT NULL AND hidden_at <= $1', [cutoff]),
  ]);
  return { deletedLocations: locRes.rowCount, deletedMeetingPoints: mpRes.rowCount };
}

/**
 * FR-43: Grup sohbeti mesajlarını getirir (ilk açılışta son 50 mesaj).
 */
export async function listChatMessages(tripId, { beforeId = null } = {}) {
  if (!env.features.chat) {
    throw new AppError(400, 'Grup sohbeti özelliği şu an kapalıdır.', { code: 'CHAT_DISABLED' });
  }
  const id = Number(tripId);
  const tripRes = await query('SELECT status FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });

  const params = [id, SYSTEM_LIMITS.CHAT_INITIAL_PAGE_SIZE];
  let whereExtra = '';
  if (beforeId) {
    params.push(Number(beforeId));
    whereExtra = `AND tm.id < $3`;
  }

  const res = await query(
    `SELECT tm.id, tm.sender_id, tm.body, tm.created_at, u.full_name AS sender_name
     FROM trip_messages tm
     LEFT JOIN users u ON u.id = tm.sender_id
     WHERE tm.trip_id = $1 ${whereExtra}
     ORDER BY tm.id DESC
     LIMIT $2`,
    params,
  );

  const messages = res.rows.reverse().map((r) => ({
    id: Number(r.id),
    senderId: r.sender_id ? Number(r.sender_id) : null,
    senderName: r.sender_id ? r.sender_name : 'Sistem',
    body: r.body,
    createdAt: r.created_at,
  }));

  return {
    messages,
    isReadOnly: [TRIP_STATUSES.COMPLETED, TRIP_STATUSES.CANCELLED].includes(tripRes.rows[0].status),
  };
}

/**
 * FR-43: Grup sohbetine düz metin mesaj gönderme.
 */
export async function sendChatMessage(tripId, userId, { body } = {}) {
  if (!env.features.chat) {
    throw new AppError(400, 'Grup sohbeti özelliği şu an kapalıdır.', { code: 'CHAT_DISABLED' });
  }
  const id = Number(tripId);
  const tripRes = await query('SELECT status FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });

  if ([TRIP_STATUSES.COMPLETED, TRIP_STATUSES.CANCELLED].includes(tripRes.rows[0].status)) {
    throw new AppError(400, 'Tamamlandı veya İptal Edildi durumundaki gezide sohbet salt okunurdur.', {
      code: 'CHAT_READ_ONLY',
    });
  }

  const check = validateChatMessage(body);
  if (!check.valid) {
    throw new AppError(400, check.error, {
      code: 'VALIDATION_ERROR',
      fieldErrors: { body: check.error },
    });
  }

  const current = now();
  const ins = await query(
    `INSERT INTO trip_messages (trip_id, sender_id, body, created_at)
     VALUES ($1, $2, $3, $4)
     RETURNING id, body, created_at`,
    [id, userId, check.text, current],
  );

  const userRes = await query('SELECT full_name FROM users WHERE id = $1', [userId]);
  const dto = {
    id: Number(ins.rows[0].id),
    senderId: Number(userId),
    senderName: userRes.rows[0]?.full_name || 'Üye',
    body: ins.rows[0].body,
    createdAt: ins.rows[0].created_at,
  };

  emitToTrip(id, 'chat:message', dto);
  return { message: dto };
}

/**
 * FR-44 (Bonus): Buluşma noktası belirleme (yalnız Devam Ediyor gezide Gezi Sahibi).
 */
export async function setMeetingPoint(tripId, payload = {}) {
  const id = Number(tripId);
  const tripRes = await query('SELECT status FROM trips WHERE id = $1', [id]);
  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  if (tripRes.rows[0].status !== TRIP_STATUSES.IN_PROGRESS) {
    throw new AppError(400, 'Buluşma noktası yalnızca Devam Ediyor durumundaki gezide belirlenebilir.', {
      code: 'TRIP_NOT_IN_PROGRESS',
    });
  }

  const validation = validateMeetingPointInput(payload);
  if (!validation.valid) {
    throw new AppError(400, 'Lütfen buluşma noktası bilgilerini kontrol edin.', {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const s = validation.sanitized;
  const current = now();

  await query(
    `INSERT INTO trip_meeting_points (trip_id, latitude, longitude, meeting_time, note, updated_at, hidden_at)
     VALUES ($1, $2, $3, $4, $5, $6, NULL)
     ON CONFLICT (trip_id)
     DO UPDATE SET
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       meeting_time = EXCLUDED.meeting_time,
       note = EXCLUDED.note,
       updated_at = EXCLUDED.updated_at,
       hidden_at = NULL`,
    [id, s.latitude, s.longitude, s.meetingTime, s.note, current],
  );

  const mpDto = {
    latitude: s.latitude,
    longitude: s.longitude,
    meetingTime: s.meetingTime,
    note: s.note,
    updatedAt: current,
  };

  const sysIns = await query(
    `INSERT INTO trip_messages (trip_id, sender_id, body, created_at)
     VALUES ($1, NULL, $2, $3)
     RETURNING id, body, created_at`,
    [id, `Buluşma noktası belirlendi: ${s.meetingTime}${s.note ? ` (${s.note})` : ''}`, current],
  );

  if (env.features.chat) {
    emitToTrip(id, 'chat:message', {
      id: Number(sysIns.rows[0].id),
      senderId: null,
      senderName: 'Sistem',
      body: sysIns.rows[0].body,
      createdAt: sysIns.rows[0].created_at,
    });
  }
  emitToTrip(id, 'meeting_point:update', mpDto);

  return { meetingPoint: mpDto };
}

/**
 * FR-44.2–44.4: Buluşma noktasına canlı varış süresi (ORS Directions 5sn zaman aşımı, toplu taşımada yürüyerek).
 */
export async function getMeetingPointEta(tripId, userId) {
  const id = Number(tripId);
  const [tripRes, mpRes, locRes] = await Promise.all([
    query('SELECT transport_mode FROM trips WHERE id = $1', [id]),
    query('SELECT * FROM trip_meeting_points WHERE trip_id = $1 AND hidden_at IS NULL', [id]),
    query(
      `SELECT latitude, longitude FROM trip_locations
       WHERE trip_id = $1 AND user_id = $2 AND is_sharing = TRUE AND hidden_at IS NULL`,
      [id, userId],
    ),
  ]);

  if (mpRes.rowCount === 0) {
    return { hasMeetingPoint: false };
  }
  const mp = mpRes.rows[0];
  const meetingPoint = {
    latitude: Number(mp.latitude),
    longitude: Number(mp.longitude),
    meetingTime: mp.meeting_time,
    note: mp.note,
  };

  if (locRes.rowCount === 0) {
    return {
      hasMeetingPoint: true,
      meetingPoint,
      available: false,
      reason: 'Varış sürenizi görmek için konum paylaşımını açın.',
    };
  }

  const tripMode = tripRes.rows[0]?.transport_mode || TRANSPORT_MODES.WALKING;
  const effectiveMode =
    tripMode === TRANSPORT_MODES.TRANSIT ? TRANSPORT_MODES.WALKING : tripMode;

  try {
    const quota = await checkAndConsumeOrsQuota('directions');
    if (!quota.allowed) {
      throw new Error(quota.reason);
    }
    const dir = await fetchOrsDirections({
      mode: effectiveMode,
      from: { latitude: locRes.rows[0].latitude, longitude: locRes.rows[0].longitude },
      to: { latitude: meetingPoint.latitude, longitude: meetingPoint.longitude },
    });
    return {
      hasMeetingPoint: true,
      meetingPoint,
      available: true,
      mode: effectiveMode,
      isWalkingFallbackForTransit: tripMode === TRANSPORT_MODES.TRANSIT,
      durationMinutes: ceilMinutesFromSeconds(dir.durationSeconds),
      distanceMeters: dir.distanceMeters,
    };
  } catch (err) {
    console.error(`[ORS Directions ETA Hatası] Gezi ${id}:`, err.message);
    return {
      hasMeetingPoint: true,
      meetingPoint,
      available: false,
      reason: 'Şu an hesaplanamıyor, birazdan tekrar denenecek.',
    };
  }
}

/**
 * FR-45 (Bonus): Gezi üyesinin plana mekan önermesi (aynı anda max 3 bekleyen öneri).
 */
export async function suggestVenueByMember(tripId, userId, { venueId }) {
  const id = Number(tripId);
  const vId = Number(venueId);
  if (!Number.isInteger(vId) || vId <= 0) {
    throw new AppError(400, 'Geçerli bir mekan seçin.', { code: 'INVALID_VENUE' });
  }

  const [tripRes, venueRes, pendingRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query('SELECT * FROM venues WHERE id = $1', [vId]),
    query(
      `SELECT COUNT(*)::int AS cnt FROM trip_venue_suggestions
       WHERE trip_id = $1 AND user_id = $2 AND status = 'pending'`,
      [id, userId],
    ),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];
  if (![TRIP_STATUSES.DRAFT, TRIP_STATUSES.PLANNED].includes(trip.status)) {
    throw new AppError(400, 'Öneri yalnızca Taslak veya Planlandı durumundaki gezide yapılabilir.', {
      code: 'INVALID_STATUS',
    });
  }
  if (venueRes.rowCount === 0 || venueRes.rows[0].status !== 'active') {
    throw new AppError(404, 'Aktif mekan bulunamadı.', { code: 'VENUE_NOT_FOUND' });
  }
  if (venueRes.rows[0].city !== trip.city) {
    throw new AppError(400, 'Yalnızca gezinin şehrindeki mekanlar önerilebilir.', {
      code: 'CITY_MISMATCH',
    });
  }
  if (pendingRes.rows[0].cnt >= SYSTEM_LIMITS.MAX_PENDING_SUGGESTIONS_PER_MEMBER) {
    throw new AppError(400, 'Aynı gezide aynı anda en fazla 3 bekleyen öneriniz olabilir.', {
      code: 'MAX_PENDING_SUGGESTIONS',
    });
  }

  const ins = await query(
    `INSERT INTO trip_venue_suggestions (trip_id, user_id, venue_id, status, created_at)
     VALUES ($1, $2, $3, 'pending', $4)
     RETURNING id`,
    [id, userId, vId, now()],
  );

  await createNotification({
    userId: Number(trip.owner_id),
    type: NOTIFICATION_TYPES.VENUE_SUGGESTION_RECEIVED,
    message: `"${trip.name}" gezisi için yeni mekan önerisi: ${venueRes.rows[0].name}.`,
    link: `/gezilerim/${id}/grup`,
    tripId: id,
  });

  return { suggestionId: Number(ins.rows[0].id), status: 'pending' };
}

export async function decideVenueSuggestion(tripId, ownerId, suggestionId, { decision }) {
  const id = Number(tripId);
  const sugId = Number(suggestionId);
  if (!['accept', 'reject'].includes(decision)) {
    throw new AppError(400, 'Geçersiz öneri kararı.', { code: 'INVALID_DECISION' });
  }

  const res = await query(
    `SELECT tvs.*, t.name AS trip_name, t.status AS trip_status, v.name AS venue_name
     FROM trip_venue_suggestions tvs
     INNER JOIN trips t ON t.id = tvs.trip_id
     INNER JOIN venues v ON v.id = tvs.venue_id
     WHERE tvs.id = $1 AND tvs.trip_id = $2`,
    [sugId, id],
  );
  if (res.rowCount === 0) throw new AppError(404, 'Öneri bulunamadı.', { code: 'SUGGESTION_NOT_FOUND' });
  const sug = res.rows[0];
  if (sug.status !== 'pending') {
    throw new AppError(400, 'Bu öneri zaten değerlendirilmiş.', { code: 'SUGGESTION_DECIDED' });
  }

  const current = now();
  if (decision === 'accept') {
    // Taslakta doğrudan gezi listesine ekle; Planlandıysa yalnız öneri kabul durumunu işaretle
    if (sug.trip_status === TRIP_STATUSES.DRAFT) {
      await addVenueToTripList(id, sug.venue_id);
    }
    await query(
      `UPDATE trip_venue_suggestions SET status = 'accepted', decided_at = $1 WHERE id = $2`,
      [current, sugId],
    );
  } else {
    await query(
      `UPDATE trip_venue_suggestions SET status = 'rejected', decided_at = $1 WHERE id = $2`,
      [current, sugId],
    );
    await createNotification({
      userId: Number(sug.user_id),
      type: NOTIFICATION_TYPES.VENUE_SUGGESTION_RECEIVED,
      message: `"${sug.trip_name}" gezisi için ${sug.venue_name} öneriniz reddedildi.`,
      link: `/gezilerim/${id}/grup`,
      tripId: id,
    });
  }

  return getTripGroupDetails(id, ownerId, true);
}

/**
 * FR-27: Gezi haritası (gün renkli sıra numaralı ziyaretler, saklanan yol çizgisi, konumlar, buluşma noktası).
 */
export async function getTripMapData(tripId, viewerUserId, { dayIndex = null } = {}) {
  const id = Number(tripId);
  const [tripRes, daysRes, eventsRes, locData, mpRes] = await Promise.all([
    query('SELECT * FROM trips WHERE id = $1', [id]),
    query('SELECT day_index, trip_date FROM trip_days WHERE trip_id = $1 ORDER BY day_index ASC', [
      id,
    ]),
    query(
      `SELECT pe.*, v.name, v.latitude, v.longitude, v.category
       FROM plan_events pe
       LEFT JOIN venues v ON v.id = pe.venue_id
       WHERE pe.trip_id = $1
       ORDER BY pe.day_index ASC, pe.event_order ASC`,
      [id],
    ),
    listTripLocations(id, viewerUserId),
    query('SELECT * FROM trip_meeting_points WHERE trip_id = $1 AND hidden_at IS NULL', [id]),
  ]);

  if (tripRes.rowCount === 0) throw new AppError(404, 'Gezi bulunamadı.', { code: 'TRIP_NOT_FOUND' });
  const trip = tripRes.rows[0];

  // Varsayılan gün: Devam Ediyor gezide bugün, diğerlerinde 1. gün (FR-27.3)
  const todayIso = toIstanbulDateKey(now());
  let selectedDayIndex = Number(dayIndex);
  if (!Number.isInteger(selectedDayIndex) || !daysRes.rows.some((d) => d.day_index === selectedDayIndex)) {
    const todayMatch =
      trip.status === TRIP_STATUSES.IN_PROGRESS
        ? daysRes.rows.find((d) => toIsoDate(d.trip_date) === todayIso)
        : null;
    selectedDayIndex = todayMatch ? todayMatch.day_index : daysRes.rows[0]?.day_index || 1;
  }

  const markers = [];
  const visitSeqByDay = new Map();
  const selectedDayVisits = [];
  const transitionModeByToVenue = new Map();

  for (const ev of eventsRes.rows) {
    if (ev.event_type === 'visit' && ev.venue_id) {
      const seq = (visitSeqByDay.get(ev.day_index) || 0) + 1;
      visitSeqByDay.set(ev.day_index, seq);
      const marker = {
        dayIndex: ev.day_index,
        sequence: seq,
        color: DAY_COLORS[(ev.day_index - 1) % DAY_COLORS.length],
        venueId: Number(ev.venue_id),
        venueName: ev.name,
        category: ev.category,
        latitude: Number(ev.latitude),
        longitude: Number(ev.longitude),
        startTime: ev.start_time,
        endTime: ev.end_time,
      };
      markers.push(marker);
      if (ev.day_index === selectedDayIndex) {
        selectedDayVisits.push(marker);
      }
    } else if (ev.event_type === 'transition' && ev.day_index === selectedDayIndex && ev.venue_id) {
      transitionModeByToVenue.set(Number(ev.venue_id), ev.transport_mode || trip.transport_mode);
    }
  }

  // Seçili günün geçişleri için yol çizgileri (FR-27.4: ilk alınışından sonra route_geometries'de saklanır; toplu taşımada çizilmez)
  const polylines = [];
  let routeLineWarning = null;

  for (let i = 1; i < selectedDayVisits.length; i += 1) {
    const fromV = selectedDayVisits[i - 1];
    const toV = selectedDayVisits[i];
    const mode = transitionModeByToVenue.get(toV.venueId) || trip.transport_mode;
    if (mode === TRANSPORT_MODES.TRANSIT) continue;

    const cachedRes = await query(
      `SELECT geometry FROM route_geometries
       WHERE from_venue_id = $1 AND to_venue_id = $2 AND transport_mode = $3`,
      [fromV.venueId, toV.venueId, mode],
    );

    if (cachedRes.rowCount > 0) {
      polylines.push({
        fromVenueId: fromV.venueId,
        toVenueId: toV.venueId,
        mode,
        geometry: cachedRes.rows[0].geometry,
      });
      continue;
    }

    try {
      const quota = await checkAndConsumeOrsQuota('directions');
      if (!quota.allowed) {
        throw new Error(quota.reason);
      }
      const dir = await fetchOrsDirections({
        mode,
        from: { latitude: fromV.latitude, longitude: fromV.longitude },
        to: { latitude: toV.latitude, longitude: toV.longitude },
      });
      await query(
        `INSERT INTO route_geometries (from_venue_id, to_venue_id, transport_mode, geometry, fetched_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (from_venue_id, to_venue_id, transport_mode) DO NOTHING`,
        [fromV.venueId, toV.venueId, mode, JSON.stringify(dir.geometry), now()],
      );
      polylines.push({
        fromVenueId: fromV.venueId,
        toVenueId: toV.venueId,
        mode,
        geometry: dir.geometry,
      });
    } catch (err) {
      console.error(`[ORS Directions Harita Hatası] Gezi ${id}:`, err.message);
      routeLineWarning = 'Rota çizgisi şu an gösterilemiyor.';
    }
  }

  const mp = mpRes.rows[0];
  return {
    tripId: id,
    tripName: trip.name,
    status: trip.status,
    selectedDayIndex,
    days: daysRes.rows.map((d) => ({
      dayIndex: d.day_index,
      date: toIsoDate(d.trip_date),
      color: DAY_COLORS[(d.day_index - 1) % DAY_COLORS.length],
    })),
    markers,
    polylines,
    routeLineWarning,
    locations: locData.locations,
    meetingPoint: mp
      ? {
          latitude: Number(mp.latitude),
          longitude: Number(mp.longitude),
          meetingTime: mp.meeting_time,
          note: mp.note,
        }
      : null,
  };
}
