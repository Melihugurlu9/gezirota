import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { SYSTEM_LIMITS } from '@gezirota/shared/businessRules';
import { formatDateTime } from '@gezirota/shared/locale';
import { env } from './config/env.js';
import { now } from './utils/clock.js';
import authRoutes from './routes/authRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import venueRoutes from './routes/venueRoutes.js';
import transportRoutes from './routes/transportRoutes.js';
import tripRoutes from './routes/tripRoutes.js';
import trackingRoutes from './routes/trackingRoutes.js';
import groupRoutes from './routes/groupRoutes.js';
import summaryReviewRoutes from './routes/summaryReviewRoutes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin: env.clientOrigin,
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Sağlık kontrolü
  app.get('/api/health', (_req, res) => {
    const current = now();
    res.status(200).json({
      status: 'ok',
      timezone: SYSTEM_LIMITS.TIMEZONE,
      serverTime: formatDateTime(current),
    });
  });

  // M1 Kullanıcı ve Hesap rotaları (FR-01 – FR-06)
  app.use('/api/auth', authRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api/notifications', notificationRoutes);

  // M2 Mekan Kataloğu ve M4 Ulaşım rotaları (FR-07 – FR-10, FR-24 – FR-29)
  app.use('/api', venueRoutes);
  app.use('/api', transportRoutes);

  // M3 Gezi Planlama ve M5 Bütçe rotaları (FR-12 – FR-23, FR-30)
  app.use('/api', tripRoutes);

  // M6 Gezi Takibi, M7 Grup Gezisi, M4 Harita ve M8 Özet/Yorum rotaları (FR-27, FR-31 – FR-49)
  app.use('/api', trackingRoutes);
  app.use('/api', groupRoutes);
  app.use('/api', summaryReviewRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
