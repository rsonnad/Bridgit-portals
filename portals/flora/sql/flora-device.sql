-- Flora — on-device store (SQLite), same shapes as the cloud tables.
-- In Bridgit these are the applet's declared tables (package/applet.json,
-- processing.tables); the phone keeps them in its local database. Insert-only.
-- synced_at is local bookkeeping: NULL until the cloud store confirms the row
-- by read-back. Sync = send rows WHERE synced_at IS NULL in table order
-- (flora, flora_photos, flora_location_history, flora_care_log); same UUID
-- twice is a no-op in the cloud, so retries are safe and devices never conflict.
CREATE TABLE IF NOT EXISTS flora (
  id TEXT PRIMARY KEY, name TEXT, species TEXT, headline TEXT, photo_url TEXT, source_photo TEXT,
  space_id TEXT, light_note TEXT, water_frequency TEXT, remind_email TEXT,
  created_by TEXT, created_at TEXT NOT NULL, synced_at TEXT);
CREATE TABLE IF NOT EXISTS flora_photos (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL REFERENCES flora(id), photo_url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','camera','system')),
  added_by_name TEXT, taken_at TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 1, note TEXT,
  created_at TEXT NOT NULL, synced_at TEXT);
CREATE TABLE IF NOT EXISTS flora_care_log (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL REFERENCES flora(id),
  action TEXT NOT NULL CHECK (action IN ('note','problem','photo','watered','moved','checked','treated','camera_check',
    'reassess_requested','prescription','ongoing_care','general_notes','identified','light_note','settings','selected',
    'ongoing_completed')),
  note TEXT, problem_flag INTEGER NOT NULL DEFAULT 0, photo_url TEXT, details TEXT /* JSON */,
  created_by TEXT, created_at TEXT NOT NULL, synced_at TEXT);
CREATE TABLE IF NOT EXISTS flora_location_history (
  id TEXT PRIMARY KEY, flora_id TEXT NOT NULL REFERENCES flora(id), from_space_id TEXT, to_space_id TEXT,
  moved_by TEXT, note TEXT, moved_at TEXT NOT NULL, synced_at TEXT);
CREATE INDEX IF NOT EXISTS flora_photos_plant ON flora_photos(flora_id, taken_at);
CREATE INDEX IF NOT EXISTS flora_care_log_plant ON flora_care_log(flora_id, created_at);
CREATE INDEX IF NOT EXISTS flora_care_log_unsynced ON flora_care_log(synced_at) WHERE synced_at IS NULL;
-- append-only: the app never updates or deletes ledger rows (synced_at excepted)
CREATE TRIGGER IF NOT EXISTS flora_care_log_no_edit BEFORE UPDATE OF action, note, details, flora_id ON flora_care_log
  BEGIN SELECT RAISE(ABORT, 'flora_care_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS flora_care_log_no_delete BEFORE DELETE ON flora_care_log
  BEGIN SELECT RAISE(ABORT, 'flora_care_log is append-only'); END;
