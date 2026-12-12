import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  checkProximity,
  getTodayView,
  handleTrackingAction,
} from '../services/trackingService.js';

const router = Router();
const tripIdParam = (req) => req.params.tripId;

router.use(requireAuth);

// FR-31: Bugün ekranı (Sahip işaretler, Üye salt okunur görür)
router.get(
  '/trips/:tripId/today',
  requirePermission(PERMISSIONS.VIEW_FULL_TRIP_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const isOwner = req.tripRelation === 'owner';
      const data = await getTodayView(req.params.tripId, req.user.id, isOwner);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-31 – FR-34: Gezi sırasında işaretleme, uzatma, yeniden planlama, geri alma (Yalnız Sahip)
router.post(
  '/trips/:tripId/tracking',
  requirePermission(PERMISSIONS.TRACK_TRIP_PROGRESS, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await handleTrackingAction(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-35: Konuma göre 150m varış yakınlık kontrolü
router.post(
  '/trips/:tripId/proximity-check',
  requirePermission(PERMISSIONS.TRACK_TRIP_PROGRESS, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await checkProximity(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
