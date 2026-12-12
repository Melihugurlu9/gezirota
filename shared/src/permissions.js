/**
 * SRS v1.1 Bölüm 2.3 Yetki Matrisi (FR-04 / NFR-05)
 *
 * Kullanıcı bağlam rolleri:
 *  - traveler_unrelated : Gezgin (geziyle ilgisiz)
 *  - trip_owner         : Gezi Sahibi
 *  - trip_member        : Gezi Üyesi
 *  - admin              : Yönetici
 *
 * Ziyaretçi (giriş yapmamış) bu matristeki hiçbir işleme erişemez -> 401.
 * Matriste false olan her hücre için sunucu 403 döndürür ve arayüz ilgili düğmeyi göstermez.
 */

export const ACCESS_ROLES = Object.freeze({
  TRAVELER_UNRELATED: 'traveler_unrelated',
  TRIP_OWNER: 'trip_owner',
  TRIP_MEMBER: 'trip_member',
  ADMIN: 'admin',
});

export const PERMISSIONS = Object.freeze({
  // Mekanlar ve yorumlar
  VIEW_VENUES_AND_REVIEWS: 'view_venues_and_reviews',

  // Gezi yaşam döngüsü ve paylaşım
  CREATE_TRIP: 'create_trip',
  VIEW_SHARED_TRIP_PREVIEW: 'view_shared_trip_preview',
  SEND_OR_WITHDRAW_JOIN_REQUEST: 'send_or_withdraw_join_request',
  VIEW_FULL_TRIP_PLAN: 'view_full_trip_plan',
  MANAGE_TRIP_AND_PLAN: 'manage_trip_and_plan',
  MANAGE_TRIP_VISIBILITY: 'manage_trip_visibility',
  MANAGE_JOIN_REQUESTS_AND_MEMBERS: 'manage_join_requests_and_members',
  LEAVE_TRIP: 'leave_trip',

  // Gezi takibi ve grup
  TRACK_TRIP_PROGRESS: 'track_trip_progress',
  VIEW_TRIP_MAP: 'view_trip_map',
  SHARE_AND_VIEW_LOCATIONS: 'share_and_view_locations',
  USE_GROUP_CHAT: 'use_group_chat',
  SET_MEETING_POINT: 'set_meeting_point',
  SUGGEST_VENUE_TO_PLAN: 'suggest_venue_to_plan',

  // Özet ve değerlendirme
  VIEW_TRIP_SUMMARY: 'view_trip_summary',
  RATE_AND_REVIEW_VISITED_VENUE: 'rate_and_review_visited_venue',

  // Yönetici işlemleri
  ADMIN_MANAGE_VENUES: 'admin_manage_venues',
  ADMIN_MANAGE_TRANSPORT: 'admin_manage_transport',
  ADMIN_MODERATE_REVIEWS: 'admin_moderate_reviews',
});

/**
 * Bölüm 2.3 tablosunun birebir kod karşılığı.
 * "—" (uygulanamaz) hücreleri güvenlik açısından false olarak tanımlanır.
 */
export const PERMISSION_MATRIX = Object.freeze({
  [PERMISSIONS.VIEW_VENUES_AND_REVIEWS]: Object.freeze({
    traveler_unrelated: true,
    trip_owner: true,
    trip_member: true,
    admin: true,
  }),
  [PERMISSIONS.CREATE_TRIP]: Object.freeze({
    traveler_unrelated: true,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.VIEW_SHARED_TRIP_PREVIEW]: Object.freeze({
    traveler_unrelated: true, // geçerli bağlantıyla ya da Keşfet'ten
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.SEND_OR_WITHDRAW_JOIN_REQUEST]: Object.freeze({
    traveler_unrelated: true,
    trip_owner: false,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.VIEW_FULL_TRIP_PLAN]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.MANAGE_TRIP_AND_PLAN]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.MANAGE_TRIP_VISIBILITY]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.MANAGE_JOIN_REQUESTS_AND_MEMBERS]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.LEAVE_TRIP]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: false,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.TRACK_TRIP_PROGRESS]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.VIEW_TRIP_MAP]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.SHARE_AND_VIEW_LOCATIONS]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.USE_GROUP_CHAT]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.SET_MEETING_POINT]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: false,
    admin: false,
  }),
  [PERMISSIONS.SUGGEST_VENUE_TO_PLAN]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: false,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.VIEW_TRIP_SUMMARY]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.RATE_AND_REVIEW_VISITED_VENUE]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: true,
    trip_member: true,
    admin: false,
  }),
  [PERMISSIONS.ADMIN_MANAGE_VENUES]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: false,
    trip_member: false,
    admin: true,
  }),
  [PERMISSIONS.ADMIN_MANAGE_TRANSPORT]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: false,
    trip_member: false,
    admin: true,
  }),
  [PERMISSIONS.ADMIN_MODERATE_REVIEWS]: Object.freeze({
    traveler_unrelated: false,
    trip_owner: false,
    trip_member: false,
    admin: true,
  }),
});

/**
 * Kullanıcının sistem rolü ve (varsa) gezi ilişkisine göre Bölüm 2.3 rolünü belirler.
 */
export function resolveAccessRole(user, tripRelation = null) {
  if (!user) return null;
  if (user.role === 'admin') return ACCESS_ROLES.ADMIN;
  if (tripRelation === 'owner') return ACCESS_ROLES.TRIP_OWNER;
  if (tripRelation === 'member') return ACCESS_ROLES.TRIP_MEMBER;
  return ACCESS_ROLES.TRAVELER_UNRELATED;
}

/**
 * Verilen bağlam rolünün ilgili işleme yetkisi olup olmadığını döndürür.
 */
export function hasPermission(accessRole, permission) {
  if (!accessRole || !permission) return false;
  const row = PERMISSION_MATRIX[permission];
  if (!row) return false;
  return Boolean(row[accessRole]);
}
