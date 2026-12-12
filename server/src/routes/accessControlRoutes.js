import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';

const router = Router();

const tripIdParam = (req) => req.params.tripId;

// Tüm bu uç noktalar oturum gerektirir (oturumsuz -> 401, yetkisiz -> 403)
router.use(requireAuth);

// --- Gezi bazlı yetki matrisi uç noktaları (Bölüm 2.3, FR-04, NFR-05) ---
router.get(
  '/trips/:tripId/preview',
  requirePermission(PERMISSIONS.VIEW_SHARED_TRIP_PREVIEW, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.post(
  '/trips/:tripId/join-requests',
  requirePermission(PERMISSIONS.SEND_OR_WITHDRAW_JOIN_REQUEST, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.patch(
  '/trips/:tripId/visibility',
  requirePermission(PERMISSIONS.MANAGE_TRIP_VISIBILITY, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.post(
  '/trips/:tripId/join-requests/:requestId/decision',
  requirePermission(PERMISSIONS.MANAGE_JOIN_REQUESTS_AND_MEMBERS, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.delete(
  '/trips/:tripId/members/me',
  requirePermission(PERMISSIONS.LEAVE_TRIP, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.post(
  '/trips/:tripId/tracking',
  requirePermission(PERMISSIONS.TRACK_TRIP_PROGRESS, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.get(
  '/trips/:tripId/map',
  requirePermission(PERMISSIONS.VIEW_TRIP_MAP, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.get(
  '/trips/:tripId/locations',
  requirePermission(PERMISSIONS.SHARE_AND_VIEW_LOCATIONS, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.get(
  '/trips/:tripId/chat',
  requirePermission(PERMISSIONS.USE_GROUP_CHAT, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.put(
  '/trips/:tripId/meeting-point',
  requirePermission(PERMISSIONS.SET_MEETING_POINT, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.post(
  '/trips/:tripId/suggestions',
  requirePermission(PERMISSIONS.SUGGEST_VENUE_TO_PLAN, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.get(
  '/trips/:tripId/summary',
  requirePermission(PERMISSIONS.VIEW_TRIP_SUMMARY, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

router.post(
  '/trips/:tripId/reviews',
  requirePermission(PERMISSIONS.RATE_AND_REVIEW_VISITED_VENUE, tripIdParam),
  (_req, res) => res.status(200).json({ ok: true }),
);

// --- Yönetici yorum denetimi (Bölüm 2.3: Yalnızca Yönetici -> Gezgin 403) ---
router.patch(
  '/admin/reviews/:reviewId',
  requirePermission(PERMISSIONS.ADMIN_MODERATE_REVIEWS),
  (_req, res) => {
    return res.status(200).json({ ok: true });
  },
);

export default router;
