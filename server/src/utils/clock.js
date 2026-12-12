/**
 * Test Edilebilir Sistem Saati Modülü (NFR-17)
 *
 * Test ortamında sistem saati MOCK_NOW ortam değişkeni veya setClock()/advanceClock()
 * ile taklit edilebilir. Böylece 24 saat oturum süresi, 15 dk hesap kilidi ve
 * 30 gün bildirim saklama süresi deterministik olarak test edilir.
 */

let customNowFn = null;

export function now() {
  if (customNowFn) {
    const val = customNowFn();
    return val instanceof Date ? new Date(val.getTime()) : new Date(val);
  }
  if (process.env.MOCK_NOW) {
    const parsed = new Date(process.env.MOCK_NOW);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
}

export function setClock(fixedDateOrFn) {
  if (typeof fixedDateOrFn === 'function') {
    customNowFn = fixedDateOrFn;
  } else {
    const fixedMs = new Date(fixedDateOrFn).getTime();
    customNowFn = () => new Date(fixedMs);
  }
}

export function advanceClock(ms) {
  const current = now().getTime();
  setClock(new Date(current + ms));
}

export function resetClock() {
  customNowFn = null;
}
