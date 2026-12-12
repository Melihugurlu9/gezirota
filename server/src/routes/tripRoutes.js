import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  addVenueToTripList,
  approveTrip,
  cancelTrip,
  createTrip,
  editTripPlan,
  finishTrip,
  generateTripRoute,
  getTripPlan,
  listUserTrips,
  removeVenueFromTripList,
  reopenTripForEditing,
  suggestVenuesForTrip,
  updateTrip,
} from '../services/tripService.js';

const router = Router();
const tripIdParam = (req) => req.params.tripId;

router.use(requireAuth);

// FR-22: Gezilerim listesi (Aktif / Geçmiş)
router.get('/trips', requirePermission(PERMISSIONS.CREATE_TRIP), async (req, res, next) => {
  try {
    const data = await listUserTrips(req.user.id);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-12: Yeni gezi oluşturma
router.post('/trips', requirePermission(PERMISSIONS.CREATE_TRIP), async (req, res, next) => {
  try {
    const plan = await createTrip(req.user.id, req.body ?? {});
    return res.status(201).json(plan);
  } catch (err) {
    return next(err);
  }
});

// FR-16, FR-18, FR-30: Gezi planı ve bütçe detayı (Sahip ve Üye görebilir)
router.get(
  '/trips/:tripId/plan',
  requirePermission(PERMISSIONS.VIEW_FULL_TRIP_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const isOwner = req.tripRelation === 'owner';
      const plan = await getTripPlan(req.params.tripId, req.user.id, isOwner);
      return res.status(200).json(plan);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-12.5: Gezi bilgilerini düzenleme (yalnız Gezi Sahibi)
router.patch(
  '/trips/:tripId',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await updateTrip(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-13: Gezi listesine mekan ekleme ("Ben seçeyim")
router.post(
  '/trips/:tripId/list',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await addVenueToTripList(req.params.tripId, req.body?.venueId);
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-13: Gezi listesinden mekan çıkarma
router.delete(
  '/trips/:tripId/list/:venueId',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await removeVenueFromTripList(req.params.tripId, req.params.venueId);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-14: "Bana öner"
router.post(
  '/trips/:tripId/suggest',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await suggestVenuesForTrip(req.params.tripId, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-15: "Rotayı oluştur"
router.post(
  '/trips/:tripId/route',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await generateTripRoute(req.params.tripId, {
        confirmOverwrite: Boolean(req.body?.confirmOverwrite),
      });
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-17: Planı elle düzenleme (a-h)
router.post(
  '/trips/:tripId/plan/edit',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await editTripPlan(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-19: Planı onaylama
router.post(
  '/trips/:tripId/approve',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await approveTrip(req.params.tripId, req.user.id, {
        confirmUnplaced: Boolean(req.body?.confirmUnplaced),
      });
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-20: Planı düzenlemeye açma
router.post(
  '/trips/:tripId/reopen',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await reopenTripForEditing(req.params.tripId, req.user.id);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-21: Geziyi iptal etme
router.post(
  '/trips/:tripId/cancel',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await cancelTrip(req.params.tripId, req.user.id);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-23.3: Geziyi bitirme
router.post(
  '/trips/:tripId/finish',
  requirePermission(PERMISSIONS.MANAGE_TRIP_AND_PLAN, tripIdParam),
  async (req, res, next) => {
    try {
      const result = await finishTrip(req.params.tripId, req.user.id);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
