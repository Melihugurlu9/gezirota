-- GeziRota Temel Altyapı ve M1 Şeması (SRS v1.1 Bölüm 3.5)
-- Tüm zaman damgaları TIMESTAMPTZ (Europe/Istanbul saat dilimiyle uyumlu)

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(50) NOT NULL,
  email VARCHAR(100) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'traveler' CHECK (role IN ('traveler', 'admin')),
  failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  locked_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- FR-01: E-posta büyük/küçük harfe duyarsız benzersiz
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

-- FR-02: Sunucu tarafında saklanan 24 saatlik oturumlar (NFR-15 kalıcılık)
CREATE TABLE IF NOT EXISTS sessions (
  id BIGSERIAL PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

-- FR-06: Uygulama içi bildirim merkezi (30 gün saklanır, sonra silinir)
CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(60) NOT NULL,
  message TEXT NOT NULL,
  link VARCHAR(255) NOT NULL DEFAULT '/',
  trip_id BIGINT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, is_read) WHERE is_read = FALSE;
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications (created_at);

-- Temel Gezi / Katılımcı / Katılma İsteği tabloları (FR-04 yetki matrisi & FR-05 profil istekleri için temel)
CREATE TABLE IF NOT EXISTS trips (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name VARCHAR(60) NOT NULL,
  city VARCHAR(40) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  daily_start_time VARCHAR(5) NOT NULL DEFAULT '09:00',
  daily_end_time VARCHAR(5) NOT NULL DEFAULT '20:00',
  transport_mode VARCHAR(20) NOT NULL DEFAULT 'walking' CHECK (transport_mode IN ('walking', 'driving', 'cycling', 'transit')),
  budget_tl NUMERIC(10, 2) NULL CHECK (budget_tl IS NULL OR (budget_tl >= 0 AND budget_tl <= 100000)),
  status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'planned', 'in_progress', 'completed', 'cancelled')),
  visibility VARCHAR(20) NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'link', 'public')),
  share_code VARCHAR(64) NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_trips_owner_id ON trips (owner_id);

CREATE TABLE IF NOT EXISTS trip_people (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  user_id BIGINT NULL REFERENCES users(id) ON DELETE CASCADE,
  label VARCHAR(30) NULL,
  age_group VARCHAR(10) NOT NULL CHECK (age_group IN ('0-6', '7-17', '18-64', '65+')),
  is_student BOOLEAN NOT NULL DEFAULT FALSE,
  role VARCHAR(20) NOT NULL CHECK (role IN ('owner', 'member', 'guest')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_trip_people_trip_user
  ON trip_people (trip_id, user_id)
  WHERE user_id IS NOT NULL;

-- FR-05 (madde 3) & FR-39: Kullanıcının gönderdiği katılma istekleri
CREATE TABLE IF NOT EXISTS join_requests (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  sender_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  age_group VARCHAR(10) NOT NULL CHECK (age_group IN ('0-6', '7-17', '18-64', '65+')),
  is_student BOOLEAN NOT NULL DEFAULT FALSE,
  note VARCHAR(200) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn', 'expired')),
  rejection_reason VARCHAR(200) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_join_requests_sender ON join_requests (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_join_requests_trip ON join_requests (trip_id, status);
