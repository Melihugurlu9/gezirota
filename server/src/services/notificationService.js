import { SYSTEM_LIMITS } from '@gezirota/shared/businessRules';
import { MESSAGES } from '@gezirota/shared/messages';
import { NOTIFICATION_TYPES, VALID_NOTIFICATION_TYPES } from '@gezirota/shared/notificationTypes';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { emitToUser } from '../realtime/socketServer.js';

function formatNotificationDto(row) {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    type: row.type,
    message: row.message,
    link: row.link,
    tripId: row.trip_id !== null ? Number(row.trip_id) : null,
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

function getRetentionCutoff() {
  return new Date(now().getTime() - SYSTEM_LIMITS.NOTIFICATION_RETENTION_MS);
}

/**
 * FR-06: Sadece uygulama içi bildirim oluşturur (e-posta, SMS ve push gönderilmez).
 * FR-41 / AC-14.7: "plan_updated" bildirimleri 10 dakika içinde aynı gezi ve kullanıcı için tekilleştirilir.
 */
export async function createNotification({ userId, type, message, link = '/', tripId = null }) {
  if (!VALID_NOTIFICATION_TYPES.includes(type)) {
    throw new AppError(400, 'Geçersiz bildirim türü.', { code: 'INVALID_NOTIFICATION_TYPE' });
  }

  const current = now();
  let notificationRow;

  if (type === NOTIFICATION_TYPES.PLAN_UPDATED && tripId !== null) {
    const dedupCutoff = new Date(
      current.getTime() - SYSTEM_LIMITS.PLAN_UPDATED_NOTIFICATION_DEDUP_MS,
    );
    const existing = await query(
      `SELECT id FROM notifications
       WHERE user_id = $1
         AND type = $2
         AND trip_id = $3
         AND created_at >= $4
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId, type, tripId, dedupCutoff],
    );

    if (existing.rowCount > 0) {
      const updated = await query(
        `UPDATE notifications
         SET message = $1, link = $2, is_read = FALSE, created_at = $3
         WHERE id = $4
         RETURNING id, user_id, type, message, link, trip_id, is_read, created_at`,
        [message, link, current, existing.rows[0].id],
      );
      notificationRow = updated.rows[0];
    }
  }

  if (!notificationRow) {
    const inserted = await query(
      `INSERT INTO notifications (user_id, type, message, link, trip_id, is_read, created_at)
       VALUES ($1, $2, $3, $4, $5, FALSE, $6)
       RETURNING id, user_id, type, message, link, trip_id, is_read, created_at`,
      [userId, type, message, link, tripId, current],
    );
    notificationRow = inserted.rows[0];
  }

  const dto = formatNotificationDto(notificationRow);
  const unreadCount = await getUnreadCount(userId);

  // NFR-13: Gerçek zamanlı bildirim sayısı güncellemesi (Socket.IO)
  emitToUser(userId, 'notification:new', { notification: dto, unreadCount });
  emitToUser(userId, 'notification:unread_count', { unreadCount });

  return dto;
}

/**
 * FR-06: Son 30 gün içindeki bildirimleri en yeniden eskiye listeler.
 */
export async function listNotifications(userId) {
  const cutoff = getRetentionCutoff();

  const [listResult, countResult] = await Promise.all([
    query(
      `SELECT id, user_id, type, message, link, trip_id, is_read, created_at
       FROM notifications
       WHERE user_id = $1 AND created_at >= $2
       ORDER BY created_at DESC, id DESC`,
      [userId, cutoff],
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM notifications
       WHERE user_id = $1 AND is_read = FALSE AND created_at >= $2`,
      [userId, cutoff],
    ),
  ]);

  return {
    notifications: listResult.rows.map(formatNotificationDto),
    unreadCount: countResult.rows[0].count,
  };
}

export async function getUnreadCount(userId) {
  const cutoff = getRetentionCutoff();
  const result = await query(
    `SELECT COUNT(*)::int AS count
     FROM notifications
     WHERE user_id = $1 AND is_read = FALSE AND created_at >= $2`,
    [userId, cutoff],
  );
  return result.rows[0].count;
}

/**
 * FR-06.2: Tek bildirimi okundu işaretler. Başka kullanıcının bildirimine erişim 403 döner (NFR-05).
 */
export async function markNotificationAsRead(userId, notificationId) {
  const parsedId = Number(notificationId);
  if (!Number.isInteger(parsedId) || parsedId <= 0) {
    throw new AppError(404, MESSAGES.NOTIFICATION_NOT_FOUND, { code: 'NOTIFICATION_NOT_FOUND' });
  }

  const cutoff = getRetentionCutoff();
  const existing = await query(
    `SELECT id, user_id, type, message, link, trip_id, is_read, created_at
     FROM notifications
     WHERE id = $1 AND created_at >= $2`,
    [parsedId, cutoff],
  );

  if (existing.rowCount === 0) {
    throw new AppError(404, MESSAGES.NOTIFICATION_NOT_FOUND, { code: 'NOTIFICATION_NOT_FOUND' });
  }

  if (Number(existing.rows[0].user_id) !== Number(userId)) {
    throw new AppError(403, MESSAGES.FORBIDDEN, { code: 'FORBIDDEN' });
  }

  const updated = await query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE id = $1
     RETURNING id, user_id, type, message, link, trip_id, is_read, created_at`,
    [parsedId],
  );

  const unreadCount = await getUnreadCount(userId);
  emitToUser(userId, 'notification:unread_count', { unreadCount });

  return {
    notification: formatNotificationDto(updated.rows[0]),
    unreadCount,
  };
}

/**
 * FR-06.2: "Tümünü okundu say"
 */
export async function markAllNotificationsAsRead(userId) {
  const cutoff = getRetentionCutoff();
  await query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE user_id = $1 AND is_read = FALSE AND created_at >= $2`,
    [userId, cutoff],
  );

  emitToUser(userId, 'notification:unread_count', { unreadCount: 0 });
  return { unreadCount: 0 };
}

/**
 * FR-06.4: 30 günden eski bildirimleri kalıcı olarak siler.
 */
export async function purgeExpiredNotifications() {
  const cutoff = getRetentionCutoff();
  const result = await query('DELETE FROM notifications WHERE created_at < $1', [cutoff]);
  return result.rowCount;
}
