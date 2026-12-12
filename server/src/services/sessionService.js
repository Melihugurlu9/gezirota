import crypto from 'node:crypto';
import { SYSTEM_LIMITS } from '@gezirota/shared/businessRules';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';

export function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Yeni 24 saatlik oturum oluşturur (FR-02.2, NFR-15).
 */
export async function createSession(userId) {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const current = now();
  const expiresAt = new Date(current.getTime() + SYSTEM_LIMITS.SESSION_IDLE_TIMEOUT_MS);

  await query(
    `INSERT INTO sessions (token_hash, user_id, created_at, last_activity_at, expires_at)
     VALUES ($1, $2, $3, $3, $4)`,
    [tokenHash, userId, current, expiresAt],
  );

  return {
    token: rawToken,
    expiresAt,
  };
}

/**
 * Oturumu doğrular ve geçerliyse son işlem zamanını + 24 saat ileri kaydırır (FR-02.2).
 * Süresi dolmuş veya çıkış yapılmış oturumlar null döner.
 */
export async function validateAndTouchSession(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') {
    return { valid: false, reason: 'missing' };
  }

  const tokenHash = hashSessionToken(rawToken);
  const current = now();

  const result = await query(
    `SELECT
       s.id AS session_id,
       s.expires_at,
       s.revoked_at,
       u.id AS user_id,
       u.full_name,
       u.email,
       u.role,
       u.created_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1`,
    [tokenHash],
  );

  if (result.rowCount === 0) {
    return { valid: false, reason: 'invalid' };
  }

  const row = result.rows[0];

  if (row.revoked_at) {
    return { valid: false, reason: 'revoked' };
  }

  if (new Date(row.expires_at).getTime() <= current.getTime()) {
    return { valid: false, reason: 'expired' };
  }

  const newExpiresAt = new Date(current.getTime() + SYSTEM_LIMITS.SESSION_IDLE_TIMEOUT_MS);

  await query(
    `UPDATE sessions
     SET last_activity_at = $1, expires_at = $2
     WHERE id = $3`,
    [current, newExpiresAt, row.session_id],
  );

  return {
    valid: true,
    session: {
      id: Number(row.session_id),
      expiresAt: newExpiresAt,
    },
    user: {
      id: Number(row.user_id),
      fullName: row.full_name,
      email: row.email,
      role: row.role,
      createdAt: row.created_at,
    },
  };
}

/**
 * Çıkışta oturumu sunucuda geçersiz kılar (FR-02.3).
 */
export async function revokeSession(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return;
  const tokenHash = hashSessionToken(rawToken);
  await query(
    `UPDATE sessions
     SET revoked_at = $1
     WHERE token_hash = $2 AND revoked_at IS NULL`,
    [now(), tokenHash],
  );
}

/**
 * Süresi dolmuş veya iptal edilmiş eski oturum kayıtlarını temizler.
 */
export async function purgeExpiredSessions() {
  const result = await query(
    `DELETE FROM sessions
     WHERE expires_at <= $1 OR revoked_at IS NOT NULL`,
    [now()],
  );
  return result.rowCount;
}
