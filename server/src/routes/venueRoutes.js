import { Router } from 'express';
import { USER_ROLES } from '@gezirota/shared/businessRules';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  createVenue,
  deleteVenue,
  getVenueDetail,
  listVenues,
  setVenueStatus,
  updateVenue,
} from '../services/venueService.js';

const router = Router();

router.use(requireAuth);

// FR-07: Mekan listeleme ve filtreleme
router.get(
  '/venues',
  requirePermission(PERMISSIONS.VIEW_VENUES_AND_REVIEWS),
  async (req, res, next) => {
    try {
      const includePassive =
        req.user.role === USER_ROLES.ADMIN && req.query.includePassive !== 'false';

      const rawCategories = req.query.categories;
      const categories = Array.isArray(rawCategories)
        ? rawCategories
        : typeof rawCategories === 'string' && rawCategories.trim()
          ? rawCategories.split(',')
          : [];

      const data = await listVenues({
        city: req.query.city,
        categories,
        priceFilter: req.query.priceFilter || 'all',
        minRating: req.query.minRating ?? null,
        search: req.query.search || '',
        sort: req.query.sort || 'rating',
        includePassive,
      });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-08: Mekan detayı ve yorumlar
router.get(
  '/venues/:id',
  requirePermission(PERMISSIONS.VIEW_VENUES_AND_REVIEWS),
  async (req, res, next) => {
    try {
      const includePassive = req.user.role === USER_ROLES.ADMIN;
      const data = await getVenueDetail(req.params.id, {
        page: req.query.page,
        includePassive,
      });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-09: Yeni mekan ekleme (Yönetici)
router.post(
  '/admin/venues',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_VENUES),
  async (req, res, next) => {
    try {
      const venue = await createVenue(req.body ?? {});
      return res.status(201).json({ venue });
    } catch (err) {
      return next(err);
    }
  },
);

// FR-09: Mekan düzenleme (Yönetici)
router.put(
  '/admin/venues/:id',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_VENUES),
  async (req, res, next) => {
    try {
      const result = await updateVenue(req.params.id, req.body ?? {});
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-10: Mekan pasifleştirme / aktifleştirme (Yönetici)
router.patch(
  '/admin/venues/:id/status',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_VENUES),
  async (req, res, next) => {
    try {
      const venue = await setVenueStatus(req.params.id, req.body?.status);
      return res.status(200).json({ venue });
    } catch (err) {
      return next(err);
    }
  },
);

// FR-10: Mekan silme (Yönetici)
router.delete(
  '/admin/venues/:id',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_VENUES),
  async (req, res, next) => {
    try {
      const result = await deleteVenue(req.params.id);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
