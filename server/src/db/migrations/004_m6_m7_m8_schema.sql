-- GeziRota M6 (Gezi Takibi), M7 (Grup Gezisi), M4 Harita (FR-27) ve M8 (Özet & Değerlendirme) Şeması

-- FR-31, FR-33: Plandaki ziyaret gerçek saatleri, geri alma ve çift gönderim koruması
ALTER TABLE plan_events
  ADD COLUMN IF NOT EXISTS actual_arrival_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS actual_departure_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS may_miss BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_marked_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS previous_visit_status VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100) NULL;

CREATE INDEX IF NOT EXISTS idx_plan_events_idempotency
  ON plan_events (trip_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- FR-27.4: ORS Directions yol çizgisi geometrileri (ilk alınışından sonra saklanır)
CREATE TABLE IF NOT EXISTS route_geometries (
  id BIGSERIAL PRIMARY KEY,
  from_venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  to_venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  transport_mode VARCHAR(20) NOT NULL CHECK (transport_mode IN ('walking', 'driving', 'cycling')),
  geometry JSONB NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_route_geometries_pair_mode UNIQUE (from_venue_id, to_venue_id, transport_mode)
);

-- FR-43: Grup sohbeti mesajları (1-500 karakter, silinmez)
CREATE TABLE IF NOT EXISTS trip_messages (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  sender_id BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  body VARCHAR(500) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trip_messages_trip_id ON trip_messages (trip_id, id DESC);

-- FR-42 & NFR-08 / RR-17: Konum paylaşımı (yalnız son konum, gizlenince/bitince en geç 5 dk içinde silinir)
CREATE TABLE IF NOT EXISTS trip_locations (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NULL,
  longitude DOUBLE PRECISION NULL,
  accuracy DOUBLE PRECISION NULL,
  measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_sharing BOOLEAN NOT NULL DEFAULT TRUE,
  hidden_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_trip_locations_trip_user UNIQUE (trip_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_trip_locations_hidden ON trip_locations (hidden_at) WHERE hidden_at IS NOT NULL;

-- FR-44 (Bonus): Buluşma noktası (gezi başına tek kayıt, tamamlanma/iptalde en geç 5 dk içinde silinir)
CREATE TABLE IF NOT EXISTS trip_meeting_points (
  trip_id BIGINT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  meeting_time VARCHAR(5) NOT NULL,
  note VARCHAR(60) NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hidden_at TIMESTAMPTZ NULL
);

-- FR-45 (Bonus): Üyenin plana mekan önermesi
CREATE TABLE IF NOT EXISTS trip_venue_suggestions (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_trip_venue_suggestions_trip_user
  ON trip_venue_suggestions (trip_id, user_id, status);

-- BR-17 & RR-09: Geziden çıkarılan üyenin 24 saat yeniden istek engeli kaydı
CREATE TABLE IF NOT EXISTS trip_member_removals (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trip_member_removals_lookup
  ON trip_member_removals (trip_id, user_id, removed_at DESC);
