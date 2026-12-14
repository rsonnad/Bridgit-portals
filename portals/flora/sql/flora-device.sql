-- Flora (Plant Care) — on-device SQLite shapes, mirroring the cloud tables.
-- Every table is append-only: UPDATE and DELETE abort. Ids are UUIDs made on
-- the device; `flora_sync` records which rows the cloud has confirmed (read
-- back), so the upload is insert-only and conflict-free.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS flora (
  id TEXT PRIMARY KEY, name TEXT, species TEXT, headline TEXT, photo_url TEXT, source_photo TEXT,
  space_id TEXT, light_note TEXT, water_frequency TEXT, remind_email TEXT, created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS flora_photos (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL, photo_url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'camera', 'system')),
  added_by_name TEXT, taken_at TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 1, note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS flora_care_log (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('note', 'problem', 'photo', 'watered', 'moved', 'checked', 'treated',
    'camera_check', 'reassess_requested', 'prescription', 'identified', 'light_note', 'settings')),
  note TEXT, problem_flag INTEGER NOT NULL DEFAULT 0, photo_url TEXT, details TEXT, created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS flora_location_history (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL, from_space_id TEXT, to_space_id TEXT, moved_by TEXT, note TEXT,
  moved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS flora_photos_plant ON flora_photos (flora_id, taken_at);
CREATE INDEX IF NOT EXISTS flora_care_log_plant ON flora_care_log (flora_id, created_at);
CREATE INDEX IF NOT EXISTS flora_location_plant ON flora_location_history (flora_id, moved_at);

-- Append-only: no edits, no deletes (Remove of the applet drops the tables).
CREATE TRIGGER IF NOT EXISTS flora_no_update BEFORE UPDATE ON flora BEGIN SELECT RAISE(ABORT, 'flora is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_no_delete BEFORE DELETE ON flora BEGIN SELECT RAISE(ABORT, 'flora is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_photos_no_update BEFORE UPDATE ON flora_photos BEGIN SELECT RAISE(ABORT, 'flora_photos is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_photos_no_delete BEFORE DELETE ON flora_photos BEGIN SELECT RAISE(ABORT, 'flora_photos is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_care_log_no_update BEFORE UPDATE ON flora_care_log BEGIN SELECT RAISE(ABORT, 'flora_care_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_care_log_no_delete BEFORE DELETE ON flora_care_log BEGIN SELECT RAISE(ABORT, 'flora_care_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_location_no_update BEFORE UPDATE ON flora_location_history BEGIN SELECT RAISE(ABORT, 'flora_location_history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_location_no_delete BEFORE DELETE ON flora_location_history BEGIN SELECT RAISE(ABORT, 'flora_location_history is append-only'); END;

-- Sync bookkeeping (itself append-only): one row per record the cloud confirmed.
CREATE TABLE IF NOT EXISTS flora_sync (
  table_name TEXT NOT NULL, row_id TEXT NOT NULL,
  confirmed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (table_name, row_id)
);
-- Rows still to send, in dependency order:
--   SELECT 'flora', id FROM flora WHERE id NOT IN (SELECT row_id FROM flora_sync WHERE table_name = 'flora')
--   UNION ALL ... flora_photos, flora_location_history, flora_care_log
