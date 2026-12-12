/**
 * Uygulama Hatası Sınıfı (NFR-10)
 * İstemciye yalnızca kontrollü, Türkçe hata mesajları ve alan bazlı hatalar döner.
 * Yığın izi (stack trace) ve SQL ayrıntıları hiçbir zaman istemciye gönderilmez.
 */

export class AppError extends Error {
  constructor(status, message, { code = 'APP_ERROR', fieldErrors = null } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}
