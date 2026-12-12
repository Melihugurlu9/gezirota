/**
 * Yerelleştirme ve Biçimlendirme Modülü (NFR-16, C6)
 * - Saat dilimi: Europe/Istanbul
 * - Tarih: GG.AA.YYYY
 * - Saat (24 saat): SS:DD
 * - Tarih + Saat: GG.AA.YYYY SS:DD
 * - Para birimi: 1.640,00 TL
 */

import { SYSTEM_LIMITS } from './businessRules.js';
import { roundCurrency } from './rounding.js';

export const APP_TIMEZONE = SYSTEM_LIMITS.TIMEZONE;
export const APP_LOCALE = SYSTEM_LIMITS.LOCALE;

function getIstanbulParts(input) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Geçersiz tarih değeri: ${input}`);
  }

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = Object.create(null);
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  // Bazı ortamlarda gece yarısı "24" dönebilir; 24 saatlik formatta "00" olmalı
  if (parts.hour === '24') {
    parts.hour = '00';
  }

  return parts;
}

/**
 * GG.AA.YYYY biçiminde tarih döndürür (Europe/Istanbul).
 */
export function formatDate(input) {
  const { day, month, year } = getIstanbulParts(input);
  return `${day}.${month}.${year}`;
}

/**
 * 24 saatlik SS:DD biçiminde saat döndürür (Europe/Istanbul).
 */
export function formatTime(input) {
  const { hour, minute } = getIstanbulParts(input);
  return `${hour}:${minute}`;
}

/**
 * GG.AA.YYYY SS:DD biçiminde tarih ve saat döndürür (Europe/Istanbul).
 */
export function formatDateTime(input) {
  const { day, month, year, hour, minute } = getIstanbulParts(input);
  return `${day}.${month}.${year} ${hour}:${minute}`;
}

/**
 * Europe/Istanbul saat diliminde YYYY-MM-DD (ISO gün anahtarı) döndürür.
 */
export function toIstanbulDateKey(input) {
  const { day, month, year } = getIstanbulParts(input);
  return `${year}-${month}-${day}`;
}

/**
 * Para tutarını "1.640,00 TL" biçiminde formatlar (NFR-16, RR-10 yarım kuruş yukarı).
 */
export function formatCurrency(amount) {
  const rounded = roundCurrency(amount);
  const isNegative = rounded < 0;
  const abs = Math.abs(rounded);
  const [intPart, decPart] = abs.toFixed(2).split('.');
  const withThousands = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${isNegative ? '-' : ''}${withThousands},${decPart} ${SYSTEM_LIMITS.CURRENCY_SYMBOL}`;
}

/**
 * Süreyi dakika cinsinden okunabilir Türkçe biçime çevirir (örn. 90 -> "1 sa 30 dk").
 */
export function formatDurationMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) return `${mins} dk`;
  if (mins === 0) return `${hours} sa`;
  return `${hours} sa ${mins} dk`;
}
