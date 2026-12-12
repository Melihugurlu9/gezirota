-- GeziRota M2 (Mekan Kataloğu) ve M4 (Süre Tablosu & Ulaşım) Şeması (SRS v1.1 Bölüm 3.5)

-- FR-07 – FR-10: Mekanlar
CREATE TABLE IF NOT EXISTS venues (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  city VARCHAR(40) NOT NULL,
  category VARCHAR(30) NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude >= 35.0 AND latitude <= 43.0),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude >= 25.0 AND longitude <= 45.0),
  opening_hours JSONB NOT NULL,
  default_visit_minutes INTEGER NOT NULL CHECK (
    default_visit_minutes >= 15
    AND default_visit_minutes <= 480
    AND default_visit_minutes % 15 = 0
  ),
  ticket_price_tl NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (ticket_price_tl >= 0 AND ticket_price_tl <= 10000),
  season_start VARCHAR(5) NULL,
  season_end VARCHAR(5) NULL,
  special_time_start VARCHAR(5) NULL,
  special_time_end VARCHAR(5) NULL,
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'passive')),
  transport_data_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (transport_data_status IN ('ready', 'pending')),
  is_placeholder_data BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- FR-09: Aynı şehirde benzersiz ad (büyük/küçük harfe duyarsız)
CREATE UNIQUE INDEX IF NOT EXISTS idx_venues_city_name_lower ON venues (city, LOWER(name));
CREATE INDEX IF NOT EXISTS idx_venues_city_status ON venues (city, status);

-- FR-24: Süre tablosu (her şehir, ulaşım türü ve sıralı mekan çifti A->B)
CREATE TABLE IF NOT EXISTS travel_times (
  id BIGSERIAL PRIMARY KEY,
  city VARCHAR(40) NOT NULL,
  from_venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  to_venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  transport_mode VARCHAR(20) NOT NULL CHECK (transport_mode IN ('walking', 'driving', 'cycling')),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds >= 0),
  distance_meters INTEGER NOT NULL CHECK (distance_meters >= 0),
  source VARCHAR(20) NOT NULL DEFAULT 'real',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_travel_times_pair_mode UNIQUE (from_venue_id, to_venue_id, transport_mode)
);

CREATE INDEX IF NOT EXISTS idx_travel_times_city_mode ON travel_times (city, transport_mode);

-- FR-29.3 & BR-10: Ortalama hız ve sabit pay ayarları
CREATE TABLE IF NOT EXISTS transport_speed_settings (
  transport_mode VARCHAR(20) PRIMARY KEY CHECK (transport_mode IN ('walking', 'driving', 'cycling', 'transit')),
  speed_kmh NUMERIC(5, 2) NOT NULL,
  fixed_minutes INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO transport_speed_settings (transport_mode, speed_kmh, fixed_minutes)
VALUES
  ('walking', 4.50, 0),
  ('cycling', 14.00, 0),
  ('driving', 25.00, 10),
  ('transit', 15.00, 10)
ON CONFLICT (transport_mode) DO NOTHING;

-- FR-29.1 & FR-29.2: Şehir ve ulaşım türü bazında senkronizasyon durumu
CREATE TABLE IF NOT EXISTS transport_sync_status (
  city VARCHAR(40) NOT NULL,
  transport_mode VARCHAR(20) NOT NULL CHECK (transport_mode IN ('walking', 'driving', 'cycling')),
  last_success_at TIMESTAMPTZ NULL,
  last_attempt_at TIMESTAMPTZ NULL,
  last_manual_trigger_at TIMESTAMPTZ NULL,
  last_error TEXT NULL,
  PRIMARY KEY (city, transport_mode)
);

-- C4: ORS kota takip kaydı (Dakika / Gün)
CREATE TABLE IF NOT EXISTS ors_quota_usage (
  id BIGSERIAL PRIMARY KEY,
  endpoint_type VARCHAR(20) NOT NULL CHECK (endpoint_type IN ('matrix', 'directions', 'geocoding')),
  called_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ors_quota_type_time ON ors_quota_usage (endpoint_type, called_at DESC);

-- FR-08, FR-47, FR-48: Yorumlar
CREATE TABLE IF NOT EXISTS reviews (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  trip_id BIGINT NULL REFERENCES trips(id) ON DELETE SET NULL,
  rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment TEXT NULL,
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_reviews_user_venue UNIQUE (user_id, venue_id)
);

CREATE INDEX IF NOT EXISTS idx_reviews_venue_visible ON reviews (venue_id, is_hidden, created_at DESC);

-- FR-10 & FR-09.4: Gezi listesi, günleri ve plan etkinlikleri
CREATE TABLE IF NOT EXISTS trip_list_items (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  venue_id BIGINT NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL DEFAULT 0,
  is_placed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_trip_list_items_trip_venue UNIQUE (trip_id, venue_id)
);

CREATE TABLE IF NOT EXISTS trip_days (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  day_index INTEGER NOT NULL CHECK (day_index >= 1),
  trip_date DATE NOT NULL,
  custom_start_time VARCHAR(5) NULL,
  custom_end_time VARCHAR(5) NULL,
  is_valid BOOLEAN NOT NULL DEFAULT TRUE,
  validation_issues JSONB NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT uq_trip_days_trip_day UNIQUE (trip_id, day_index)
);

CREATE TABLE IF NOT EXISTS plan_events (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  day_index INTEGER NOT NULL CHECK (day_index >= 1),
  event_order INTEGER NOT NULL CHECK (event_order >= 0),
  event_type VARCHAR(20) NOT NULL CHECK (event_type IN ('visit', 'transition', 'lunch', 'wait')),
  start_time VARCHAR(5) NOT NULL,
  end_time VARCHAR(5) NOT NULL,
  venue_id BIGINT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  visit_minutes INTEGER NULL,
  visit_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (visit_status IN ('pending', 'checked_in', 'visited', 'skipped')),
  transport_mode VARCHAR(20) NULL,
  duration_minutes INTEGER NULL,
  distance_meters INTEGER NULL,
  source VARCHAR(20) NULL
);

CREATE INDEX IF NOT EXISTS idx_plan_events_trip_day ON plan_events (trip_id, day_index, event_order);
CREATE INDEX IF NOT EXISTS idx_plan_events_venue ON plan_events (venue_id);
