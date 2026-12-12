import bcrypt from 'bcryptjs';
import { BUSINESS_RULES, USER_ROLES } from '@gezirota/shared/businessRules';
import { MESSAGES } from '@gezirota/shared/messages';
import { ceilMinutesFromMs } from '@gezirota/shared/rounding';
import { validateLoginInput, validateRegistrationInput } from '@gezirota/shared/validation';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';
import { createSession, revokeSession } from './sessionService.js';

// Kayıtlı olmayan e-posta denemelerinde zamanlama farkını azaltmak için sahte hash
const DUMMY_BCRYPT_HASH = '$2a$10$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234';

function formatUserDto(row) {
  return {
    id: Number(row.id),
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

/**
 * FR-01: Kayıt olma
 * - Gezgin rolüyle hesap oluşturur (Yönetici oluşturulamaz).
 * - E-posta büyük/küçük harfe duyarsız benzersizdir.
 * - Şifre bcrypt (maliyet >= 10) ile saklanır (NFR-04).
 * - Başarılı kayıtta oturum otomatik açılır.
 */
export async function registerUser({ fullName, email, password, passwordConfirm }) {
  const validation = validateRegistrationInput({ fullName, email, password, passwordConfirm });
  if (!validation.valid) {
    throw new AppError(400, MESSAGES.VALIDATION_FAILED, {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const normalizedEmail = validation.sanitized.email;
  const normalizedName = validation.sanitized.fullName;

  const existing = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [
    normalizedEmail,
  ]);

  if (existing.rowCount > 0) {
    throw new AppError(409, MESSAGES.EMAIL_ALREADY_EXISTS, {
      code: 'EMAIL_EXISTS',
      fieldErrors: { email: MESSAGES.EMAIL_ALREADY_EXISTS },
    });
  }

  const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
  const current = now();

  let inserted;
  try {
    inserted = await query(
      `INSERT INTO users (full_name, email, password_hash, role, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)
       RETURNING id, full_name, email, role, created_at`,
      [normalizedName, normalizedEmail, passwordHash, USER_ROLES.TRAVELER, current],
    );
  } catch (err) {
    // Eşzamanlı kayıt yarışında benzersizlik ihlali (PostgreSQL 23505)
    if (err.code === '23505') {
      throw new AppError(409, MESSAGES.EMAIL_ALREADY_EXISTS, {
        code: 'EMAIL_EXISTS',
        fieldErrors: { email: MESSAGES.EMAIL_ALREADY_EXISTS },
      });
    }
    throw err;
  }

  const user = formatUserDto(inserted.rows[0]);
  const session = await createSession(user.id);

  return {
    user,
    sessionToken: session.token,
    expiresAt: session.expiresAt,
  };
}

/**
 * FR-02 & FR-03 (BR-20): Giriş ve Hesap Kilitleme
 * - 5 art arda hatalı şifrede hesap 15 dakika kilitlenir.
 * - Kilitliyken doğru şifre de reddedilir ve kalan süre yukarı yuvarlanmış dakika olarak döner.
 * - Kayıtlı olmayan e-posta hiçbir hesabı kilitlemez ve aynı genel hata mesajını döner.
 */
export async function loginUser({ email, password }) {
  const validation = validateLoginInput({ email, password });
  if (!validation.valid) {
    throw new AppError(400, MESSAGES.VALIDATION_FAILED, {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  const normalizedEmail = validation.sanitized.email;
  const current = now();

  const result = await query(
    `SELECT id, full_name, email, password_hash, role, failed_login_attempts, locked_until, created_at
     FROM users
     WHERE LOWER(email) = LOWER($1)`,
    [normalizedEmail],
  );

  if (result.rowCount === 0) {
    // Kayıtlı olmayan e-posta: hesap kilitlemez, genel mesaj döner
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
    throw new AppError(401, MESSAGES.INVALID_CREDENTIALS, {
      code: 'INVALID_CREDENTIALS',
    });
  }

  const row = result.rows[0];
  let failedAttempts = Number(row.failed_login_attempts) || 0;

  // Aktif kilit kontrolü (FR-03.2)
  if (row.locked_until) {
    const lockedUntilMs = new Date(row.locked_until).getTime();
    if (lockedUntilMs > current.getTime()) {
      const remainingMinutes = ceilMinutesFromMs(lockedUntilMs - current.getTime());
      throw new AppError(423, MESSAGES.accountLocked(remainingMinutes), {
        code: 'ACCOUNT_LOCKED',
      });
    }
    // Kilit süresi dolmuş -> sayacı sıfırla (FR-03.3)
    failedAttempts = 0;
    await query(
      `UPDATE users
       SET failed_login_attempts = 0, locked_until = NULL, updated_at = $1
       WHERE id = $2`,
      [current, row.id],
    );
  }

  const passwordMatches = await bcrypt.compare(password, row.password_hash);

  if (!passwordMatches) {
    const nextFailed = failedAttempts + 1;

    if (nextFailed >= BUSINESS_RULES.BR20_MAX_FAILED_LOGIN_ATTEMPTS) {
      const lockedUntil = new Date(current.getTime() + BUSINESS_RULES.BR20_LOCKOUT_DURATION_MS);
      await query(
        `UPDATE users
         SET failed_login_attempts = $1, locked_until = $2, updated_at = $3
         WHERE id = $4`,
        [nextFailed, lockedUntil, current, row.id],
      );
      throw new AppError(
        423,
        MESSAGES.accountLocked(BUSINESS_RULES.BR20_LOCKOUT_DURATION_MINUTES),
        { code: 'ACCOUNT_LOCKED' },
      );
    }

    await query(
      `UPDATE users
       SET failed_login_attempts = $1, updated_at = $2
       WHERE id = $3`,
      [nextFailed, current, row.id],
    );

    throw new AppError(401, MESSAGES.INVALID_CREDENTIALS, {
      code: 'INVALID_CREDENTIALS',
    });
  }

  // Başarılı giriş -> hatalı deneme sayacını ve kilidi sıfırla (FR-03.3)
  if (failedAttempts > 0 || row.locked_until) {
    await query(
      `UPDATE users
       SET failed_login_attempts = 0, locked_until = NULL, updated_at = $1
       WHERE id = $2`,
      [current, row.id],
    );
  }

  const user = formatUserDto(row);
  const session = await createSession(user.id);

  return {
    user,
    sessionToken: session.token,
    expiresAt: session.expiresAt,
  };
}

/**
 * FR-02.3: Çıkış
 */
export async function logoutUser(rawToken) {
  await revokeSession(rawToken);
}
