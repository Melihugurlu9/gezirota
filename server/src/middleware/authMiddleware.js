import { hasPermission, resolveAccessRole } from '@gezirota/shared/permissions';
import { MESSAGES } from '@gezirota/shared/messages';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { validateAndTouchSession } from '../services/sessionService.js';

export function extractSessionToken(req) {
  const cookieToken = req.cookies?.[env.sessionCookieName];
  if (cookieToken) return cookieToken;

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

/**
 * Oturum doğrulama ara yazılımı (FR-02, FR-04, NFR-05).
 * Oturumsuz veya süresi dolmuş/geçersiz isteklerde 401 döner.
 */
export async function requireAuth(req, res, next) {
  try {
    const token = extractSessionToken(req);
    if (!token) {
      return res.status(401).json({
        error: MESSAGES.AUTH_REQUIRED,
        code: 'AUTH_REQUIRED',
      });
    }

    const result = await validateAndTouchSession(token);
    if (!result.valid) {
      const isExpired = result.reason === 'expired';
      return res.status(401).json({
        error: isExpired ? MESSAGES.SESSION_EXPIRED : MESSAGES.AUTH_REQUIRED,
        code: isExpired ? 'SESSION_EXPIRED' : 'AUTH_REQUIRED',
      });
    }

    req.user = result.user;
    req.session = result.session;
    req.sessionToken = token;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Kullanıcının belirli bir geziyle olan ilişkisini veritabanından çözer ('owner' | 'member' | null).
 */
export async function resolveUserTripRelation(userId, tripId) {
  const parsedTripId = Number(tripId);
  if (!Number.isInteger(parsedTripId) || parsedTripId <= 0) {
    return null;
  }

  const tripResult = await query('SELECT owner_id FROM trips WHERE id = $1', [parsedTripId]);
  if (tripResult.rowCount === 0) {
    return null;
  }

  if (Number(tripResult.rows[0].owner_id) === Number(userId)) {
    return 'owner';
  }

  const memberResult = await query(
    `SELECT 1 FROM trip_people
     WHERE trip_id = $1 AND user_id = $2 AND role = 'member'`,
    [parsedTripId, userId],
  );

  if (memberResult.rowCount > 0) {
    return 'member';
  }

  return null;
}

/**
 * SRS Bölüm 2.3 Yetki Matrisi Denetim Ara Yazılımı (FR-04, NFR-05).
 * Matriste "Hayır" olan her hücre için 403 döndürür.
 *
 * @param {string} permission PERMISSIONS sabiti
 * @param {(req: import('express').Request) => (string|number|null)} [getTripId]
 */
export function requirePermission(permission, getTripId = null) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          error: MESSAGES.AUTH_REQUIRED,
          code: 'AUTH_REQUIRED',
        });
      }

      let tripRelation = null;
      if (typeof getTripId === 'function' && req.user.role !== 'admin') {
        const tripId = getTripId(req);
        if (tripId !== null && tripId !== undefined) {
          tripRelation = await resolveUserTripRelation(req.user.id, tripId);
        }
      }

      const accessRole = resolveAccessRole(req.user, tripRelation);
      if (!hasPermission(accessRole, permission)) {
        return res.status(403).json({
          error: MESSAGES.FORBIDDEN,
          code: 'FORBIDDEN',
        });
      }

      req.accessRole = accessRole;
      req.tripRelation = tripRelation;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
