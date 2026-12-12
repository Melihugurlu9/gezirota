-- GeziRota M3 (Gezi Planlama ve Otomatik Rota) ve M5 (Bütçe) Şema Genişletmesi (SRS v1.1 & RR-05)

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS draft_date_alert_sent BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE trip_list_items
  ADD COLUMN IF NOT EXISTS unplaced_reason TEXT NULL;

ALTER TABLE trip_days
  ADD COLUMN IF NOT EXISTS lunch_enabled BOOLEAN NULL,
  ADD COLUMN IF NOT EXISTS lunch_duration_minutes INTEGER NULL,
  ADD COLUMN IF NOT EXISTS warnings JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_trip_days_lunch_duration'
  ) THEN
    ALTER TABLE trip_days
      ADD CONSTRAINT chk_trip_days_lunch_duration
      CHECK (
        lunch_duration_minutes IS NULL
        OR (
          lunch_duration_minutes >= 30
          AND lunch_duration_minutes <= 90
          AND lunch_duration_minutes % 15 = 0
        )
      );
  END IF;
END $$;

ALTER TABLE plan_events
  ADD COLUMN IF NOT EXISTS is_mode_overridden BOOLEAN NOT NULL DEFAULT FALSE;
