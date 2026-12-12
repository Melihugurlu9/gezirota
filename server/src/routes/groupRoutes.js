import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  createJoinRequest,
  decideJoinRequest,
  decideVenueSuggestion,
  getMeetingPointEta,
  getTripGroupDetails,
  getTripMapData,
  getTripPreview,
  leaveTrip,
  listChatMessages,
  listDiscoverTrips,
  listTripLocations,
  removeMember,
  sendChatMessage,
  setMeetingPoint,
  suggestVenueByMember,
  updateLocation,
  updateTripVisibility,
  withdrawJoinRequest,
} from '../services/groupService.js';

const router = Router();
const tripIdParam = (req) => req.params.tripId;

router.use(requireAuth);

// FR-37: Keşfet sayfası (Yönetici 403)
router.get('/discover', requirePermission(PERMISSIONS.CREATE_TRIP), async (req, res, next) => {
  try {
    const data = await listDiscoverTrips(req.user.id, {
      city: req.query.city || '',
      startDate: req.query.startDate || '',
      endDate: req.query.endDate || '',
    });
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-38 & NFR-19: Paylaşım koduyla gezi önizlemesi (Yönetici 403)
router.get(
  '/trips/preview/code/:code',
  requirePermission(PERMISSIONS.VIEW_SHARED_TRIP_PREVIEW),
  async (req, res, next) => {
    try {
      const data = await getTripPreview(req.user.id, { shareCode: req.params.code });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-38 & NFR-19: Keşfet'ten gezi önizlemesi
router.get(
  '/trips/:tripId/preview',
  requirePermission(PERMISSIONS.VIEW_SHARED_TRIP_PREVIEW, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await getTripPreview(req.user.id, { tripId: req.params.tripId });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-36: Görünürlük ve paylaşım kodu yönetimi (Yalnız Sahip)
router.patch(
  '/trips/:tripId/visibility',
  requirePermission(PERMISSIONS.MANAGE_TRIP_VISIBILITY, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await updateTripVisibility(req.params.tripId, req.body ?? {});
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-39: Katılma isteği gönderme
router.post(
  '/trips/:tripId/join-requests',
  requirePermission(PERMISSIONS.SEND_OR_WITHDRAW_JOIN_REQUEST, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await createJoinRequest(req.user.id, {
        tripId: req.params.tripId,
        ...(req.body ?? {}),
      });
      return res.status(201).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-39.4: Katılma isteğini geri çekme
router.delete(
  '/join-requests/:requestId',
  requirePermission(PERMISSIONS.SEND_OR_WITHDRAW_JOIN_REQUEST),
  async (req, res, next) => {
    try {
      const data = await withdrawJoinRequest(req.user.id, req.params.requestId);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// G8 Grup ekranı detayı (Sahip ve Üye görür)
router.get(
  '/trips/:tripId/group',
  requirePermission(PERMISSIONS.VIEW_FULL_TRIP_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await getTripGroupDetails(
        req.params.tripId,
        req.user.id,
        req.tripRelation === 'owner',
      );
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-40: Katılma isteğine karar verme (Onayla / Reddet – atomik)
router.post(
  '/trips/:tripId/join-requests/:requestId/decision',
  requirePermission(PERMISSIONS.MANAGE_JOIN_REQUESTS_AND_MEMBERS, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await decideJoinRequest(
        req.params.tripId,
        req.user.id,
        req.params.requestId,
        req.body ?? {},
      );
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-41.1: Geziden ayrılma (Yalnız Üye)
router.delete(
  '/trips/:tripId/members/me',
  requirePermission(PERMISSIONS.LEAVE_TRIP, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await leaveTrip(req.params.tripId, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-41.2: Üye çıkarma (Yalnız Sahip)
router.delete(
  '/trips/:tripId/members/:memberId',
  requirePermission(PERMISSIONS.MANAGE_JOIN_REQUESTS_AND_MEMBERS, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await removeMember(req.params.tripId, req.user.id, req.params.memberId);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-27: Gezi haritası (Sahip ve Üye)
router.get(
  '/trips/:tripId/map',
  requirePermission(PERMISSIONS.VIEW_TRIP_MAP, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await getTripMapData(req.params.tripId, req.user.id, {
        dayIndex: req.query.dayIndex,
      });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-42: Konum paylaşımı ve üyelerin konumunu görme (Sahip ve Üye)
router.get(
  '/trips/:tripId/locations',
  requirePermission(PERMISSIONS.SHARE_AND_VIEW_LOCATIONS, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await listTripLocations(req.params.tripId, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

router.put(
  '/trips/:tripId/locations',
  requirePermission(PERMISSIONS.SHARE_AND_VIEW_LOCATIONS, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await updateLocation(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-43: Grup sohbeti (Sahip ve Üye)
router.get(
  '/trips/:tripId/chat',
  requirePermission(PERMISSIONS.USE_GROUP_CHAT, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await listChatMessages(req.params.tripId, { beforeId: req.query.beforeId });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

router.post(
  '/trips/:tripId/chat',
  requirePermission(PERMISSIONS.USE_GROUP_CHAT, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await sendChatMessage(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(201).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-44 (Bonus): Buluşma noktası belirleme (Yalnız Sahip) ve varış süresi (Sahip ve Üye)
router.put(
  '/trips/:tripId/meeting-point',
  requirePermission(PERMISSIONS.SET_MEETING_POINT, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await setMeetingPoint(req.params.tripId, req.body ?? {});
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

router.get(
  '/trips/:tripId/meeting-point/eta',
  requirePermission(PERMISSIONS.VIEW_TRIP_MAP, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await getMeetingPointEta(req.params.tripId, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-45 (Bonus): Üyenin plana mekan önermesi ve sahibin kararı
router.post(
  '/trips/:tripId/suggestions',
  requirePermission(PERMISSIONS.SUGGEST_VENUE_TO_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await suggestVenueByMember(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(201).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

router.post(
  '/trips/:tripId/suggestions/:suggestionId/decision',
  requirePermission(PERMISSIONS.MANAGE_JOIN_REQUESTS_AND_MEMBERS, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await decideVenueSuggestion(
        req.params.tripId,
        req.user.id,
        req.params.suggestionId,
        req.body ?? {},
      );
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
