/**
 * Yuvarlama Yardımcıları (RR-10: Yarım değer yukarı / half-up)
 * - Doluluk: en yakın tam sayı (,5 yukarı)
 * - Para: en yakın kuruş (yarım kuruş yukarı)
 * - Puan: 1 ondalık (,05 yukarı)
 * - Kalan dakika / saniye->dakika / kalan saat: yukarı yuvarlama (Math.ceil)
 */

export function roundHalfUp(value, decimals = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** decimals;
  // Floating point hassasiyeti için küçük epsilon (örn. 1.005 * 100 = 100.49999999999999)
  const scaled = num * factor;
  if (scaled >= 0) {
    return Math.floor(scaled + 0.5 + 1e-10) / factor;
  }
  return -Math.floor(-scaled + 0.5 + 1e-10) / factor;
}

export function roundCurrency(amount) {
  return roundHalfUp(amount, 2);
}

export function roundRating(rating) {
  return roundHalfUp(rating, 1);
}

export function roundOccupancy(percent) {
  return roundHalfUp(percent, 0);
}

export function ceilMinutesFromMs(ms) {
  if (ms <= 0) return 0;
  return Math.ceil(ms / 60000);
}

export function ceilHoursFromMs(ms) {
  if (ms <= 0) return 0;
  return Math.ceil(ms / 3600000);
}

export function ceilMinutesFromSeconds(seconds) {
  if (seconds <= 0) return 0;
  return Math.ceil(seconds / 60);
}
