/**
 * Kullanıcı Arayüzü ve Sunucu Hata / Bilgi Mesajları (SRS v1.1)
 * Tırnak içindeki zorunlu metinler SRS ve User Stories ile birebir uyumludur.
 */

export const MESSAGES = Object.freeze({
  // FR-01 Kayıt
  EMAIL_ALREADY_EXISTS: 'Bu e-posta adresiyle kayıtlı bir hesap var.',
  FULL_NAME_INVALID:
    'Ad Soyad 2–50 karakter olmalı; yalnızca harf, boşluk, kesme işareti ve tire içerebilir.',
  EMAIL_INVALID: 'Geçerli ve en fazla 100 karakter uzunluğunda bir e-posta adresi girin.',
  PASSWORD_INVALID:
    'Şifre 8–64 karakter olmalı; en az bir harf ve en az bir rakam içermelidir.',
  PASSWORD_CONFIRM_MISMATCH: 'Şifre tekrarı şifre ile aynı olmalıdır.',

  // FR-02 Giriş / Çıkış / Oturum
  INVALID_CREDENTIALS: 'E-posta veya şifre hatalı.',
  AUTH_REQUIRED: 'Bu işlem için oturum açmanız gerekiyor.',
  SESSION_EXPIRED: 'Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın.',
  LOGOUT_SUCCESS: 'Çıkış yapıldı.',

  // FR-03 Hesap kilitleme (BR-20)
  accountLocked: (remainingMinutes) =>
    `Hesabınız çok sayıda hatalı deneme nedeniyle kilitlendi. Kalan süre: ${remainingMinutes} dakika.`,

  // FR-04 Yetki kontrolü (NFR-05)
  FORBIDDEN: 'Bu işlem için yetkiniz bulunmuyor.',

  // FR-05 Profil ve şifre değiştirme
  CURRENT_PASSWORD_WRONG: 'Mevcut şifreniz hatalı.',
  NEW_PASSWORD_SAME_AS_CURRENT: 'Yeni şifre mevcut şifrenizle aynı olamaz.',
  EMAIL_CANNOT_BE_CHANGED: 'E-posta adresi değiştirilemez.',
  PROFILE_UPDATED: 'Profil bilgileriniz güncellendi.',
  PASSWORD_UPDATED: 'Şifreniz güncellendi.',

  // FR-06 Bildirimler
  NOTIFICATION_NOT_FOUND: 'Bildirim bulunamadı.',

  // Genel (NFR-10)
  VALIDATION_FAILED: 'Lütfen işaretli alanları kontrol edin.',
  INTERNAL_ERROR: 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.',
  NOT_FOUND: 'İstenen kayıt bulunamadı.',
  NO_TRIPS_YET: 'Henüz geziniz yok',
});
