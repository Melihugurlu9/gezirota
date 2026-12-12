import http from 'node:http';
import { env } from './config/env.js';
import { createApp } from './app.js';
import { closePool } from './db/pool.js';
import { initSocketServer, closeSocketServer } from './realtime/socketServer.js';
import { getUnreadCount, purgeExpiredNotifications } from './services/notificationService.js';
import { purgeExpiredSessions } from './services/sessionService.js';
import { retryPendingVenues } from './services/transportService.js';
import { processAutomaticTripTransitions } from './services/tripService.js';
import { purgeHiddenLocations } from './services/groupService.js';

const app = createApp();
const httpServer = http.createServer(app);

initSocketServer(httpServer, { getUnreadCount });

// FR-23.2 & RR-17: Otomatik durum geçişleri ve gizlenen konumların temizliği (en geç 5 dakikada bir)
const TRANSITION_INTERVAL_MS = 5 * 60 * 1000;
const transitionTimer = setInterval(async () => {
  try {
    await processAutomaticTripTransitions();
    await purgeHiddenLocations();
  } catch (err) {
    console.error('[ZAMANLAYICI] Otomatik geçiş/temizlik hatası:', err.message);
  }
}, TRANSITION_INTERVAL_MS);
transitionTimer.unref();

// Periyodik işler (saatlik): 30 günden eski bildirimler (FR-06.4), süresi dolmuş oturumlar ve bekleyen mekan ORS çekimi (FR-24.4)
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // Saatlik
const cleanupTimer = setInterval(async () => {
  try {
    await purgeExpiredNotifications();
    await purgeExpiredSessions();
    await retryPendingVenues();
  } catch (err) {
    console.error('[ZAMANLAYICI] Periyodik iş hatası:', err.message);
  }
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

httpServer.listen(env.port, () => {
  console.log(
    `GeziRota sunucusu http://localhost:${env.port} adresinde çalışıyor (Saat dilimi: ${env.timezone})`,
  );
});

async function shutdown(signal) {
  console.log(`${signal} alındı, sunucu kapatılıyor...`);
  clearInterval(transitionTimer);
  clearInterval(cleanupTimer);
  await closeSocketServer();
  await new Promise((resolve) => httpServer.close(resolve));
  await closePool();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
