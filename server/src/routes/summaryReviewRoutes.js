import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  deleteReview,
  generateTripSummaryPdf,
  getTripSummary,
  listAdminReviews,
  setReviewHidden,
  upsertReview,
} from '../services/summaryReviewService.js';

const router = Router();
const tripIdParam = (req) => req.params.tripId;

router.use(requireAuth);

// FR-46: Gezi özeti (Sahip ve Üye görür)
router.get(
  '/trips/:tripId/summary',
  requirePermission(PERMISSIONS.VIEW_TRIP_SUMMARY, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await getTripSummary(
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

// FR-49 (Bonus): Gezi özetini PDF olarak indirme
router.get(
  '/trips/:tripId/summary/pdf',
  requirePermission(PERMISSIONS.VIEW_TRIP_SUMMARY, tripIdParam),
  async (req, res, next) => {
    try {
      const { filename, buffer } = await generateTripSummaryPdf(
        req.params.tripId,
        req.user.id,
        req.tripRelation === 'owner',
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.status(200).send(buffer);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-47: Ziyaret edilen mekana puan ve yorum verme / güncelleme
router.post(
  '/trips/:tripId/reviews',
  requirePermission(PERMISSIONS.RATE_AND_REVIEW_VISITED_VENUE, tripIdParam),
  async (req, res, next) => {
    try {
      const data = await upsertReview(req.params.tripId, req.user.id, req.body ?? {});
      return res.status(201).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-47.3: Kendi yorumunu silme
router.delete('/reviews/:reviewId', async (req, res, next) => {
  try {
    const data = await deleteReview(req.user.id, req.params.reviewId);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-48: Yönetici yorum denetimi
router.get(
  '/admin/reviews',
  requirePermission(PERMISSIONS.ADMIN_MODERATE_REVIEWS),
  async (req, res, next) => {
    try {
      const data = await listAdminReviews({ venueId: req.query.venueId || null });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

router.patch(
  '/admin/reviews/:reviewId',
  requirePermission(PERMISSIONS.ADMIN_MODERATE_REVIEWS),
  async (req, res, next) => {
    try {
      const data = await setReviewHidden(req.params.reviewId, req.body?.isHidden);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
