import { Router } from 'express';
import { SYSTEM_LIMITS, USER_ROLES } from '@gezirota/shared/businessRules';
import { MESSAGES } from '@gezirota/shared/messages';
import { isSafeReturnPath } from '@gezirota/shared/validation';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { loginUser, logoutUser, registerUser } from '../services/authService.js';

const router = Router();

function setSessionCookie(res, token) {
  res.cookie(env.sessionCookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.sessionCookieSecure,
    maxAge: SYSTEM_LIMITS.SESSION_IDLE_TIMEOUT_MS,
    path: '/',
  });
}

function clearSessionCookie(res) {
  res.clearCookie(env.sessionCookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.sessionCookieSecure,
    path: '/',
  });
}

function defaultHomeForRole(role) {
  return role === USER_ROLES.ADMIN ? '/yonetim/mekanlar' : '/gezilerim';
}

// FR-01: Kayıt olma
router.post('/register', async (req, res, next) => {
  try {
    const { fullName, email, password, passwordConfirm } = req.body ?? {};
    const result = await registerUser({ fullName, email, password, passwordConfirm });

    setSessionCookie(res, result.sessionToken);

    return res.status(201).json({
      user: result.user,
      expiresAt: result.expiresAt,
      redirectTo: defaultHomeForRole(result.user.role),
    });
  } catch (err) {
    return next(err);
  }
});

// FR-02 & FR-03: Giriş yapma ve hesap kilitleme
router.post('/login', async (req, res, next) => {
  try {
    const { email, password, returnTo } = req.body ?? {};
    const result = await loginUser({ email, password });

    setSessionCookie(res, result.sessionToken);

    // FR-02.4: Giriş öncesinde paylaşım bağlantısı açılmışsa (sadece Gezgin için) oraya yönlendir
    let redirectTo = defaultHomeForRole(result.user.role);
    if (result.user.role === USER_ROLES.TRAVELER && isSafeReturnPath(returnTo)) {
      redirectTo = returnTo;
    }

    return res.status(200).json({
      user: result.user,
      expiresAt: result.expiresAt,
      redirectTo,
    });
  } catch (err) {
    return next(err);
  }
});

// FR-02.3: Çıkış yapma
router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    await logoutUser(req.sessionToken);
    clearSessionCookie(res);
    return res.status(200).json({ message: MESSAGES.LOGOUT_SUCCESS });
  } catch (err) {
    return next(err);
  }
});

// Mevcut oturum ve kullanıcı bilgisi
router.get('/me', requireAuth, (req, res) => {
  return res.status(200).json({
    user: req.user,
    expiresAt: req.session.expiresAt,
    features: env.features,
  });
});

export default router;
