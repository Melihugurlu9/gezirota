import bcrypt from 'bcryptjs';
import { MESSAGES } from '@gezirota/shared/messages';
import {
  normalizeFullName,
  validateFullName,
  validatePasswordChangeInput,
} from '@gezirota/shared/validation';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { now } from '../utils/clock.js';
import { AppError } from '../utils/errors.js';

/**
 * FR-05: Profil bilgileri ve kullanıcının gönderdiği katılma istekleri (FR-39).
 */
export async function getProfile(userId) {
  const userResult = await query(
    `SELECT id, full_name, email, role, created_at
     FROM users
     WHERE id = $1`,
    [userId],
  );

  if (userResult.rowCount === 0) {
    throw new AppError(404, MESSAGES.NOT_FOUND, { code: 'USER_NOT_FOUND' });
  }

  const u = userResult.rows[0];

  // FR-05 madde 3: Kullanıcının gönderdiği katılma istekleri ve durumları
  const requestsResult = await query(
    `SELECT
       jr.id,
       jr.trip_id,
       t.name AS trip_name,
       t.city AS trip_city,
       t.start_date AS trip_start_date,
       t.end_date AS trip_end_date,
       jr.age_group,
       jr.is_student,
       jr.note,
       jr.status,
       jr.rejection_reason,
       jr.created_at,
       jr.decided_at
     FROM join_requests jr
     INNER JOIN trips t ON t.id = jr.trip_id
     WHERE jr.sender_id = $1
     ORDER BY jr.created_at DESC`,
    [userId],
  );

  return {
    user: {
      id: Number(u.id),
      fullName: u.full_name,
      email: u.email,
      role: u.role,
      createdAt: u.created_at,
    },
    joinRequests: requestsResult.rows.map((r) => ({
      id: Number(r.id),
      tripId: Number(r.trip_id),
      tripName: r.trip_name,
      tripCity: r.trip_city,
      tripStartDate: r.trip_start_date,
      tripEndDate: r.trip_end_date,
      ageGroup: r.age_group,
      isStudent: r.is_student,
      note: r.note,
      status: r.status,
      rejectionReason: r.rejection_reason,
      createdAt: r.created_at,
      decidedAt: r.decided_at,
    })),
  };
}

/**
 * FR-05 madde 1: Ad Soyad güncelleme (FR-01 kurallarıyla). E-posta değiştirilemez.
 */
export async function updateProfile(userId, { fullName, email }) {
  if (email !== undefined) {
    const existing = await query('SELECT email FROM users WHERE id = $1', [userId]);
    if (
      existing.rowCount > 0 &&
      String(email).trim().toLowerCase() !== existing.rows[0].email.toLowerCase()
    ) {
      throw new AppError(400, MESSAGES.EMAIL_CANNOT_BE_CHANGED, {
        code: 'EMAIL_IMMUTABLE',
        fieldErrors: { email: MESSAGES.EMAIL_CANNOT_BE_CHANGED },
      });
    }
  }

  const nameError = validateFullName(fullName);
  if (nameError) {
    throw new AppError(400, MESSAGES.VALIDATION_FAILED, {
      code: 'VALIDATION_ERROR',
      fieldErrors: { fullName: nameError },
    });
  }

  const sanitizedName = normalizeFullName(fullName);
  const result = await query(
    `UPDATE users
     SET full_name = $1, updated_at = $2
     WHERE id = $3
     RETURNING id, full_name, email, role, created_at`,
    [sanitizedName, now(), userId],
  );

  if (result.rowCount === 0) {
    throw new AppError(404, MESSAGES.NOT_FOUND, { code: 'USER_NOT_FOUND' });
  }

  const u = result.rows[0];
  return {
    id: Number(u.id),
    fullName: u.full_name,
    email: u.email,
    role: u.role,
    createdAt: u.created_at,
  };
}

/**
 * FR-05 madde 2: Şifre değiştirme
 * - Mevcut şifre yanlışsa "Mevcut şifreniz hatalı."
 * - Yeni şifre FR-01 kuralına uymalı ve mevcut şifreyle aynı olmamalıdır.
 */
export async function changePassword(userId, { currentPassword, newPassword, newPasswordConfirm }) {
  const validation = validatePasswordChangeInput({
    currentPassword,
    newPassword,
    newPasswordConfirm,
  });

  const userResult = await query('SELECT id, password_hash FROM users WHERE id = $1', [userId]);
  if (userResult.rowCount === 0) {
    throw new AppError(404, MESSAGES.NOT_FOUND, { code: 'USER_NOT_FOUND' });
  }

  const currentHash = userResult.rows[0].password_hash;

  // Önce mevcut şifre kontrolü (AC-01.8: yanlışsa "Mevcut şifreniz hatalı.")
  if (typeof currentPassword === 'string' && currentPassword.length > 0) {
    const matches = await bcrypt.compare(currentPassword, currentHash);
    if (!matches) {
      throw new AppError(400, MESSAGES.CURRENT_PASSWORD_WRONG, {
        code: 'CURRENT_PASSWORD_WRONG',
        fieldErrors: { currentPassword: MESSAGES.CURRENT_PASSWORD_WRONG },
      });
    }
  }

  if (!validation.valid) {
    throw new AppError(400, MESSAGES.VALIDATION_FAILED, {
      code: 'VALIDATION_ERROR',
      fieldErrors: validation.fieldErrors,
    });
  }

  // Yeni şifrenin mevcut hash ile aynı olup olmadığını ek güvenlik olarak doğrula
  const sameAsOld = await bcrypt.compare(newPassword, currentHash);
  if (sameAsOld) {
    throw new AppError(400, MESSAGES.NEW_PASSWORD_SAME_AS_CURRENT, {
      code: 'PASSWORD_UNCHANGED',
      fieldErrors: { newPassword: MESSAGES.NEW_PASSWORD_SAME_AS_CURRENT },
    });
  }

  const nextHash = await bcrypt.hash(newPassword, env.bcryptRounds);
  await query(
    `UPDATE users
     SET password_hash = $1, updated_at = $2
     WHERE id = $3`,
    [nextHash, now(), userId],
  );
}
