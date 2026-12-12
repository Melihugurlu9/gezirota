import { Router } from 'express';
import { PERMISSIONS } from '@gezirota/shared/permissions';
import { requireAuth, requirePermission } from '../middleware/authMiddleware.js';
import {
  getSpeedSettings,
  getTransitionDuration,
  getTransportStatus,
  refreshCityMode,
  updateSpeedSetting,
} from '../services/transportService.js';

const router = Router();

router.use(requireAuth);

// FR-25 & FR-28: İki mekan arasındaki geçiş süresini (Gerçek / BR-10 Ortalama değer) hesapla
router.get('/transport/transition', async (req, res, next) => {
  try {
    const result = await getTransitionDuration({
      fromVenueId: req.query.fromVenueId,
      toVenueId: req.query.toVenueId,
      mode: req.query.mode,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
});

// FR-29.1: Yönetici Ulaşım Verisi Durumu
router.get(
  '/admin/transport',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_TRANSPORT),
  async (_req, res, next) => {
    try {
      const status = await getTransportStatus();
      return res.status(200).json(status);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-29.2: "Şimdi güncelle" (şehir + tür bazında 10 dakikada bir)
router.post(
  '/admin/transport/refresh',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_TRANSPORT),
  async (req, res, next) => {
    try {
      const { city, mode } = req.body ?? {};
      const result = await refreshCityMode(city, mode, { isManual: true });
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  },
);

// FR-29.3: Ortalama hız ayarlarını getir
router.get(
  '/admin/transport/speeds',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_TRANSPORT),
  async (_req, res, next) => {
    try {
      const settings = await getSpeedSettings();
      return res.status(200).json({ settings });
    } catch (err) {
      return next(err);
    }
  },
);

// FR-29.3: Ortalama hız ayarını güncelle
router.put(
  '/admin/transport/speeds/:mode',
  requirePermission(PERMISSIONS.ADMIN_MANAGE_TRANSPORT),
  async (req, res, next) => {
    try {
      const updated = await updateSpeedSetting(req.params.mode, req.body ?? {});
      return res.status(200).json({ setting: updated });
    } catch (err) {
      return next(err);
    }
  },
);

export default router;
