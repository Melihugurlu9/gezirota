/**
 * M5 Bütçe ve İndirimli Bilet Maliyeti Hesaplama Modülü (FR-30, BR-12, BR-13, RR-10)
 *
 * - Maliyet sadece mekan giriş ücretlerini kapsar.
 * - İndirimler birleşmez; kişiye uygulanabilen en yüksek indirim uygulanır.
 * - Sonuç en yakın kuruşa yuvarlanır (yarım kuruş yukarı, roundCurrency).
 */

import { BUSINESS_RULES } from './businessRules.js';
import { formatCurrency } from './locale.js';
import { roundCurrency } from './rounding.js';

export const COST_DISCLAIMER_TEXT = 'Tahmini maliyet sadece giriş ücretlerini içerir.';

/**
 * BR-12 karar tablosu:
 *  - 0–6 yaş -> %100 indirim
 *  - 7–17 yaş -> %50 indirim
 *  - 65+ yaş -> %50 indirim
 *  - Öğrenci -> %50 indirim
 *  - 18–64 yaş ve öğrenci değil -> %0 indirim
 */
export function getDiscountRate(ageGroup, isStudent = false) {
  const rates = BUSINESS_RULES.BR12_DISCOUNT_RATES;
  const ageRate = rates[ageGroup] ?? 0;
  const studentRate = isStudent ? rates.student : 0;
  return Math.max(ageRate, studentRate);
}

/**
 * Bir kişinin bir mekan için ödeyeceği giriş ücretini hesaplar (yarım kuruş yukarı).
 */
export function computePersonVenueCost(ticketPriceTl, ageGroup, isStudent = false) {
  const price = Number(ticketPriceTl) || 0;
  const rate = getDiscountRate(ageGroup, isStudent);
  return roundCurrency(price * (1 - rate));
}

/**
 * FR-30: Ziyaret başına, gün başına, gezi toplamı ve kişi başına payları hesaplar.
 * FR-30.4 / AC-08.6: Üye ise yalnız kendi payı ve gezi toplamı görünür; diğer kişilerin payları ve bütçe gizlenir.
 */
export function computeTripBudget({
  days = [],
  people = [],
  budgetTl = null,
  viewerUserId = null,
  isOwner = true,
}) {
  const personAccumulator = people.map((p) => ({
    id: p.id ?? null,
    userId: p.userId ?? null,
    label: p.label || p.fullName || 'Gezgin',
    role: p.role,
    ageGroup: p.ageGroup,
    isStudent: Boolean(p.isStudent),
    totalTl: 0,
  }));

  const dayTotals = [];
  let tripTotalTl = 0;

  for (const day of days) {
    let dayCostTl = 0;
    const visitCosts = [];

    for (const visit of day.visits || []) {
      const price = Number(visit.ticketPriceTl) || 0;
      let visitTotalTl = 0;

      for (const p of personAccumulator) {
        const share = computePersonVenueCost(price, p.ageGroup, p.isStudent);
        p.totalTl = roundCurrency(p.totalTl + share);
        visitTotalTl = roundCurrency(visitTotalTl + share);
      }

      dayCostTl = roundCurrency(dayCostTl + visitTotalTl);
      visitCosts.push({
        eventId: visit.eventId ?? null,
        venueId: visit.venueId,
        totalTl: visitTotalTl,
      });
    }

    tripTotalTl = roundCurrency(tripTotalTl + dayCostTl);
    dayTotals.push({
      dayIndex: day.dayIndex,
      totalCostTl: dayCostTl,
      visitCosts,
    });
  }

  const parsedBudget =
    budgetTl !== null && budgetTl !== undefined && budgetTl !== '' ? roundCurrency(budgetTl) : null;

  let budgetWarning = null;
  let isOverBudget = false;
  if (isOwner && parsedBudget !== null && tripTotalTl > parsedBudget) {
    isOverBudget = true;
    const diff = roundCurrency(tripTotalTl - parsedBudget);
    budgetWarning = `Toplam tahmini maliyet (${formatCurrency(tripTotalTl)}) bütçenizi (${formatCurrency(parsedBudget)}) ${formatCurrency(diff)} aşıyor.`;
  }

  const ownRecord =
    viewerUserId !== null
      ? personAccumulator.find((p) => Number(p.userId) === Number(viewerUserId)) || null
      : null;

  return {
    disclaimer: COST_DISCLAIMER_TEXT,
    totalCostTl: tripTotalTl,
    dayTotals,
    myShareTl: ownRecord ? ownRecord.totalTl : null,
    // FR-30.4: Üyeye diğer kişilerin payları ve bütçe gizlidir
    personShares: isOwner ? personAccumulator : null,
    budgetTl: isOwner ? parsedBudget : null,
    isOverBudget: isOwner ? isOverBudget : false,
    budgetWarning: isOwner ? budgetWarning : null,
  };
}
