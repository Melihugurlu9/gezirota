import { Router } from 'express';
import { MESSAGES } from '@gezirota/shared/messages';
import { requireAuth } from '../middleware/authMiddleware.js';
import { changePassword, getProfile, updateProfile } from '../services/profileService.js';

const router = Router();

router.use(requireAuth);

// FR-05: Profil bilgileri + gönderilen katılma istekleri (FR-39)
router.get('/', async (req, res, next) => {
  try {
    const data = await getProfile(req.user.id);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-05.1: Ad Soyad güncelleme (E-posta değiştirilemez)
router.patch('/', async (req, res, next) => {
  try {
    const { fullName, email } = req.body ?? {};
    const user = await updateProfile(req.user.id, { fullName, email });
    return res.status(200).json({
      user,
      message: MESSAGES.PROFILE_UPDATED,
    });
  } catch (err) {
    return next(err);
  }
});

// FR-05.2: Şifre değiştirme
router.put('/password', async (req, res, next) => {
  try {
    const { currentPassword, newPassword, newPasswordConfirm } = req.body ?? {};
    await changePassword(req.user.id, { currentPassword, newPassword, newPasswordConfirm });
    return res.status(200).json({
      message: MESSAGES.PASSWORD_UPDATED,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
