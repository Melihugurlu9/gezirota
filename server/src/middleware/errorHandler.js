import { MESSAGES } from '@gezirota/shared/messages';
import { AppError } from '../utils/errors.js';

/**
 * Merkezi Hata Yakalayıcı (NFR-04, NFR-10)
 * - Kullanıcıya yalnızca Türkçe, anlaşılır mesaj döner.
 * - Yığın izi (stack trace) ve SQL hata ayrıntıları istemciye asla gönderilmez.
 * - Sunucu günlüklerinde düz metin şifre bulunmaz.
 */
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    const body = {
      error: err.message,
      code: err.code,
    };
    if (err.fieldErrors) {
      body.fieldErrors = err.fieldErrors;
    }
    return res.status(err.status).json(body);
  }

  // Geçersiz JSON gövdesi
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Geçersiz istek biçimi. Lütfen verilerinizi kontrol edin.',
      code: 'INVALID_JSON',
    });
  }

  // Beklenmeyen sunucu hatası: yalnızca güvenli özet günlüğe yazılır
  console.error(`[HATA] ${req.method} ${req.originalUrl}:`, err?.message || 'Bilinmeyen hata');

  return res.status(500).json({
    error: MESSAGES.INTERNAL_ERROR,
    code: 'INTERNAL_ERROR',
  });
}

export function notFoundHandler(_req, res) {
  return res.status(404).json({
    error: MESSAGES.NOT_FOUND,
    code: 'NOT_FOUND',
  });
}
