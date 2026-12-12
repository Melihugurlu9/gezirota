/**
 * Ortak Girdi Doğrulama Kuralları (FR-01, FR-05, NFR-06)
 * Hem ön yüz hem sunucu aynı doğrulama kurallarını kullanır.
 */

import { SYSTEM_LIMITS } from './businessRules.js';
import { MESSAGES } from './messages.js';

// Harf (Unicode, Türkçe karakterler dahil), boşluk, kesme işareti (') ve tire (-)
const FULL_NAME_REGEX = /^[\p{L}\s'-]+$/u;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HAS_LETTER_REGEX = /\p{L}/u;
const HAS_DIGIT_REGEX = /\d/;

export function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

export function normalizeFullName(fullName) {
  if (typeof fullName !== 'string') return '';
  return fullName.trim().replace(/\s+/g, ' ');
}

export function validateFullName(raw) {
  if (typeof raw !== 'string') return MESSAGES.FULL_NAME_INVALID;
  const value = normalizeFullName(raw);
  if (
    value.length < SYSTEM_LIMITS.FULL_NAME_MIN_LENGTH ||
    value.length > SYSTEM_LIMITS.FULL_NAME_MAX_LENGTH ||
    !FULL_NAME_REGEX.test(value)
  ) {
    return MESSAGES.FULL_NAME_INVALID;
  }
  return null;
}

export function validateEmail(raw) {
  if (typeof raw !== 'string') return MESSAGES.EMAIL_INVALID;
  const value = raw.trim();
  if (
    value.length === 0 ||
    value.length > SYSTEM_LIMITS.EMAIL_MAX_LENGTH ||
    !EMAIL_REGEX.test(value)
  ) {
    return MESSAGES.EMAIL_INVALID;
  }
  return null;
}

export function validatePassword(raw) {
  if (typeof raw !== 'string') return MESSAGES.PASSWORD_INVALID;
  if (
    raw.length < SYSTEM_LIMITS.PASSWORD_MIN_LENGTH ||
    raw.length > SYSTEM_LIMITS.PASSWORD_MAX_LENGTH ||
    !HAS_LETTER_REGEX.test(raw) ||
    !HAS_DIGIT_REGEX.test(raw)
  ) {
    return MESSAGES.PASSWORD_INVALID;
  }
  return null;
}

export function validateRegistrationInput({ fullName, email, password, passwordConfirm }) {
  const fieldErrors = {};

  const fullNameError = validateFullName(fullName);
  if (fullNameError) fieldErrors.fullName = fullNameError;

  const emailError = validateEmail(email);
  if (emailError) fieldErrors.email = emailError;

  const passwordError = validatePassword(password);
  if (passwordError) fieldErrors.password = passwordError;

  if (typeof passwordConfirm !== 'string' || passwordConfirm !== password) {
    fieldErrors.passwordConfirm = MESSAGES.PASSWORD_CONFIRM_MISMATCH;
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      fullName: normalizeFullName(fullName ?? ''),
      email: normalizeEmail(email ?? ''),
    },
  };
}

export function validateLoginInput({ email, password }) {
  const fieldErrors = {};
  if (typeof email !== 'string' || email.trim().length === 0) {
    fieldErrors.email = MESSAGES.EMAIL_INVALID;
  }
  if (typeof password !== 'string' || password.length === 0) {
    fieldErrors.password = 'Şifre alanı boş bırakılamaz.';
  }
  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
    sanitized: {
      email: normalizeEmail(email ?? ''),
    },
  };
}

export function validatePasswordChangeInput({ currentPassword, newPassword, newPasswordConfirm }) {
  const fieldErrors = {};

  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    fieldErrors.currentPassword = 'Mevcut şifrenizi girin.';
  }

  const newPasswordError = validatePassword(newPassword);
  if (newPasswordError) {
    fieldErrors.newPassword = newPasswordError;
  } else if (typeof currentPassword === 'string' && newPassword === currentPassword) {
    fieldErrors.newPassword = MESSAGES.NEW_PASSWORD_SAME_AS_CURRENT;
  }

  if (typeof newPasswordConfirm !== 'string' || newPasswordConfirm !== newPassword) {
    fieldErrors.newPasswordConfirm = MESSAGES.PASSWORD_CONFIRM_MISMATCH;
  }

  return {
    valid: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

/**
 * Giriş sonrası güvenli yönlendirme yolu kontrolü (açık yönlendirme / open redirect engeli).
 */
export function isSafeReturnPath(path) {
  if (typeof path !== 'string') return false;
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\');
}
