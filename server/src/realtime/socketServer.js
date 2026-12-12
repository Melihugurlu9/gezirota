import { Server } from 'socket.io';
import { env } from '../config/env.js';
import { resolveUserTripRelation } from '../middleware/authMiddleware.js';
import { validateAndTouchSession } from '../services/sessionService.js';

let ioInstance = null;

function parseCookies(cookieHeader = '') {
  const cookies = Object.create(null);
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      cookies[key] = decodeURIComponent(val);
    }
  }
  return cookies;
}

/**
 * Socket.IO sunucusunu başlatır ve her bağlantıyı oturum çerezi/token ile doğrular (NFR-05, NFR-13).
 */
export function initSocketServer(httpServer, { getUnreadCount } = {}) {
  const io = new Server(httpServer, {
    cors: {
      origin: env.clientOrigin,
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers.cookie);
      const token = cookies[env.sessionCookieName] || socket.handshake.auth?.token || null;

      const sessionResult = await validateAndTouchSession(token);
      if (!sessionResult.valid) {
        return next(new Error('AUTH_REQUIRED'));
      }

      socket.data.user = sessionResult.user;
      return next();
    } catch {
      return next(new Error('AUTH_REQUIRED'));
    }
  });

  io.on('connection', async (socket) => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);

    if (typeof getUnreadCount === 'function') {
      try {
        const unreadCount = await getUnreadCount(user.id);
        socket.emit('notification:unread_count', { unreadCount });
      } catch {
        // Bildirim sayısı alınamazsa bağlantı koparılmaz
      }
    }

    // NFR-05: Gezi odalarına yalnızca sahibi ve üyeleri katılabilir
    socket.on('trip:join', async (tripId, ack) => {
      try {
        if (user.role === 'admin') {
          if (typeof ack === 'function') ack({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        const rel = await resolveUserTripRelation(user.id, tripId);
        if (!rel) {
          if (typeof ack === 'function') ack({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        socket.join(`trip:${Number(tripId)}`);
        if (typeof ack === 'function') ack({ ok: true });
      } catch {
        if (typeof ack === 'function') ack({ ok: false, error: 'ERROR' });
      }
    });

    socket.on('trip:leave', (tripId) => {
      socket.leave(`trip:${Number(tripId)}`);
    });
  });

  ioInstance = io;
  return io;
}

export function emitToUser(userId, event, payload) {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

export function emitToTrip(tripId, event, payload) {
  if (!ioInstance) return;
  ioInstance.to(`trip:${Number(tripId)}`).emit(event, payload);
}

export function getSocketServer() {
  return ioInstance;
}

export async function closeSocketServer() {
  if (ioInstance) {
    const current = ioInstance;
    ioInstance = null;
    await new Promise((resolve) => current.close(resolve));
  }
}
