import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import {
  getUnreadCount,
  listNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '../services/notificationService.js';

const router = Router();

router.use(requireAuth);

// FR-06: Son 30 günlük bildirim listesi ve okunmamış sayısı
router.get('/', async (req, res, next) => {
  try {
    const data = await listNotifications(req.user.id);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-06.1: Sadece okunmamış bildirim sayısı
router.get('/unread-count', async (req, res, next) => {
  try {
    const unreadCount = await getUnreadCount(req.user.id);
    return res.status(200).json({ unreadCount });
  } catch (err) {
    return next(err);
  }
});

// FR-06.2: Tümünü okundu say
router.patch('/read-all', async (req, res, next) => {
  try {
    const data = await markAllNotificationsAsRead(req.user.id);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

// FR-06.2: Tek bildirimi okundu say
router.patch('/:id/read', async (req, res, next) => {
  try {
    const data = await markNotificationAsRead(req.user.id, req.params.id);
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
});

export default router;
