/**
 * Uygulama İçi Bildirim Olay Türleri (FR-06)
 * Sadece uygulama içi bildirim vardır; e-posta, SMS ve push bildirimi kapsam dışıdır.
 */

export const NOTIFICATION_TYPES = Object.freeze({
  JOIN_REQUEST_RECEIVED: 'join_request_received', // FR-39 -> Gezi sahibi
  JOIN_REQUEST_DECIDED: 'join_request_decided',   // FR-40, FR-23 -> İsteği gönderen
  REMOVED_FROM_TRIP: 'removed_from_trip',         // FR-41 -> Çıkarılan üye
  MEMBER_LEFT_TRIP: 'member_left_trip',           // FR-41 -> Gezi sahibi
  PLAN_UPDATED: 'plan_updated',                   // FR-41 -> Tüm üyeler (10 dk tekilleştirme)
  TRIP_STATUS_CHANGED: 'trip_status_changed',     // FR-20, FR-21 -> Tüm üyeler
  TRAVEL_TIME_UPDATED: 'travel_time_updated',     // FR-26 -> Gezi sahibi
  VENUE_CHANGE_AFFECTED_PLAN: 'venue_change_affected_plan', // FR-09 -> Gezi sahibi
  DRAFT_TRIP_DATE_ALERT: 'draft_trip_date_alert', // FR-23 -> Gezi sahibi
  VENUE_SUGGESTION_RECEIVED: 'venue_suggestion_received', // FR-45 (Bonus) -> Gezi sahibi
});

export const VALID_NOTIFICATION_TYPES = Object.freeze(Object.values(NOTIFICATION_TYPES));
