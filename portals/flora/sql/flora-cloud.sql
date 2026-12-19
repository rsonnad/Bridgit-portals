-- Flora — cloud store (Supabase Postgres), the shared source of truth.
-- Idempotent; run after the FLORA sections already in alpacapps
-- supabase-migrations.sql (it alters those tables, it does not recreate them).
--
-- Model: clients only INSERT, with UUIDs made on the device.
--   flora                  one row per plant; current state, maintained by triggers below
--   flora_photos           every photo ever added (timelapse source)
--   flora_care_log         every note / symptom / photo add / watering / prescription change
--   flora_location_history every space change
-- Re-sending a row is harmless (same id -> ON CONFLICT DO NOTHING in the gateway).

-- ---- columns the app writes that the first migration lacked ---------------
ALTER TABLE flora ADD COLUMN IF NOT EXISTS prescription TEXT;       -- legacy single care plan (before 2026-12-18)
ALTER TABLE flora ADD COLUMN IF NOT EXISTS general_notes TEXT;      -- species care; manual edit / re-identification only
ALTER TABLE flora ADD COLUMN IF NOT EXISTS ongoing_care TEXT;       -- what to do now, from the latest photo
ALTER TABLE flora ADD COLUMN IF NOT EXISTS light_note TEXT;
ALTER TABLE flora ADD COLUMN IF NOT EXISTS headline TEXT;
ALTER TABLE flora ADD COLUMN IF NOT EXISTS created_by TEXT;
ALTER TABLE flora ALTER COLUMN name DROP NOT NULL;          -- photo first: nobody has to name a plant
ALTER TABLE flora_care_log ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE flora_care_log ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE flora_care_log DROP CONSTRAINT IF EXISTS flora_care_log_action_check;
ALTER TABLE flora_care_log ADD CONSTRAINT flora_care_log_action_check CHECK (action IN (
  'note','problem','photo','watered','moved','checked','treated','camera_check',
  'reassess_requested','prescription','ongoing_care','general_notes','identified','light_note','settings','selected'));
ALTER TABLE flora_photos DROP CONSTRAINT IF EXISTS flora_photos_source_check;
ALTER TABLE flora_photos ADD CONSTRAINT flora_photos_source_check CHECK (source IN ('user','camera','system')) NOT VALID;
CREATE INDEX IF NOT EXISTS idx_flora_care_log_flora_time ON flora_care_log(flora_id, created_at);
CREATE INDEX IF NOT EXISTS idx_flora_care_log_by_time ON flora_care_log(created_by, created_at);

-- ---- current state is derived from the inserts ----------------------------
CREATE OR REPLACE FUNCTION flora_apply_care_log() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE days INT;
BEGIN
  IF NEW.action = 'watered' THEN
    SELECT CASE water_frequency WHEN 'daily' THEN 1 WHEN 'every_2_3_days' THEN 2 WHEN 'weekly' THEN 7
           WHEN 'every_2_weeks' THEN 14 ELSE 7 END INTO days FROM flora WHERE id = NEW.flora_id;
    UPDATE flora SET last_watered_on = NEW.created_at::date,
                     next_water_due_on = NEW.created_at::date + COALESCE(days, 7), updated_at = now()
     WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'prescription' THEN
    UPDATE flora SET prescription = COALESCE(NEW.details->>'text', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'ongoing_care' THEN
    UPDATE flora SET ongoing_care = COALESCE(NEW.details->>'text', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'general_notes' THEN
    UPDATE flora SET general_notes = COALESCE(NEW.details->>'text', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'problem' THEN
    UPDATE flora SET health_status = CASE WHEN health_status = 'problem' THEN 'problem' ELSE 'watch' END,
                     problem_notes = NEW.note, updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action IN ('checked','camera_check') AND NEW.details ? 'health' THEN
    UPDATE flora SET health_status = NEW.details->>'health',
                     last_camera_check_at = CASE WHEN NEW.action = 'camera_check' THEN NEW.created_at ELSE last_camera_check_at END,
                     last_camera_note = CASE WHEN NEW.action = 'camera_check' THEN NEW.note ELSE last_camera_note END,
                     updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'identified' THEN
    UPDATE flora SET name = COALESCE(NEW.details->>'name', name), species = COALESCE(NEW.details->>'species', species),
                     headline = COALESCE(NEW.details->>'headline', headline), updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'light_note' THEN
    UPDATE flora SET light_note = COALESCE(NEW.details->>'light_note', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
  ELSIF NEW.action = 'settings' THEN
    UPDATE flora SET water_frequency = CASE WHEN NEW.details ? 'water_frequency' THEN NEW.details->>'water_frequency' ELSE water_frequency END,
                     remind_email   = CASE WHEN NEW.details ? 'remind_email' THEN NEW.details->>'remind_email' ELSE remind_email END,
                     updated_at = now() WHERE id = NEW.flora_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS flora_care_log_apply ON flora_care_log;
CREATE TRIGGER flora_care_log_apply AFTER INSERT ON flora_care_log FOR EACH ROW EXECUTE FUNCTION flora_apply_care_log();

CREATE OR REPLACE FUNCTION flora_apply_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE flora SET space_id = NEW.to_space_id, updated_at = now() WHERE id = NEW.flora_id; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS flora_location_history_apply ON flora_location_history;
CREATE TRIGGER flora_location_history_apply AFTER INSERT ON flora_location_history FOR EACH ROW EXECUTE FUNCTION flora_apply_move();

-- newest photo is current; is_current on older rows is derived, the photo rows themselves are never edited by clients
CREATE OR REPLACE FUNCTION flora_apply_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE flora_photos SET is_current = false WHERE flora_id = NEW.flora_id AND id <> NEW.id AND taken_at <= NEW.taken_at AND is_current;
  UPDATE flora SET photo_url = NEW.photo_url, updated_at = now() WHERE id = NEW.flora_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS flora_photos_apply ON flora_photos;
CREATE TRIGGER flora_photos_apply AFTER INSERT ON flora_photos FOR EACH ROW EXECUTE FUNCTION flora_apply_photo();

-- ---- append-only for signed-in users: read + insert, no update/delete -----
DROP POLICY IF EXISTS "Staff can modify flora care log" ON flora_care_log;
DROP POLICY IF EXISTS "Staff can modify flora location history" ON flora_location_history;
DROP POLICY IF EXISTS "flora_photos staff write" ON flora_photos;
DROP POLICY IF EXISTS "flora care log insert" ON flora_care_log;
DROP POLICY IF EXISTS "flora location history insert" ON flora_location_history;
DROP POLICY IF EXISTS "flora photos insert" ON flora_photos;
CREATE POLICY "flora care log insert" ON flora_care_log FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
CREATE POLICY "flora location history insert" ON flora_location_history FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
CREATE POLICY "flora photos insert" ON flora_photos FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
-- flora keeps its staff policy (triggers + admin corrections update it).

-- ---- seed: the 12 plants keep the stable ids the app ships with -----------
-- (uuid5 of the photo file name; see portals/flora/data/plants.json). If the
-- first migration already inserted them with random ids, rows are re-keyed
-- only when nothing references them yet; otherwise the app maps by source_photo.
-- re-key safely: let id changes cascade to the ledgers
ALTER TABLE flora_care_log DROP CONSTRAINT IF EXISTS flora_care_log_flora_id_fkey;
ALTER TABLE flora_care_log ADD CONSTRAINT flora_care_log_flora_id_fkey FOREIGN KEY (flora_id) REFERENCES flora(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE flora_location_history DROP CONSTRAINT IF EXISTS flora_location_history_flora_id_fkey;
ALTER TABLE flora_location_history ADD CONSTRAINT flora_location_history_flora_id_fkey FOREIGN KEY (flora_id) REFERENCES flora(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE flora_photos DROP CONSTRAINT IF EXISTS flora_photos_flora_id_fkey;
ALTER TABLE flora_photos ADD CONSTRAINT flora_photos_flora_id_fkey FOREIGN KEY (flora_id) REFERENCES flora(id) ON DELETE CASCADE ON UPDATE CASCADE;
UPDATE flora SET id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a' WHERE source_photo = '2665.jpg' AND id <> '8c2166b5-be1a-55f5-8f8f-a05d370b203a';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '8c2166b5-be1a-55f5-8f8f-a05d370b203a', 'Golden pothos', 'Epipremnum aureum', 'Money Grows on This Vine', '/flora/plantcare/img/2665.jpg', '2665.jpg', NULL, NULL, 'weekly', 'unknown', NULL, 'Bright indirect light. Water when the top inch of soil is dry, about weekly. Feed monthly in spring/summer. Trim long vines to keep it full; cuttings root in water.', 'Latest photo (Dec 13) shows a few yellowing leaves: feel the soil before watering and water only once the top inch is dry; pinch off fully yellow leaves.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a');
UPDATE flora SET headline = 'Money Grows on This Vine', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'weekly') WHERE id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '8c2166b5-be1a-55f5-8f8f-a05d370b203a', '/flora/plantcare/img/2665.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a' AND photo_url = '/flora/plantcare/img/2665.jpg');
UPDATE flora SET id = 'ff1366f5-f2f4-5205-9515-94714d7a2473' WHERE source_photo = '2666.jpg' AND id <> 'ff1366f5-f2f4-5205-9515-94714d7a2473';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT 'ff1366f5-f2f4-5205-9515-94714d7a2473', 'Money tree', 'Pachira aquatica', 'Five leaflets, five elements, one lucky braid', '/flora/plantcare/img/2666.jpg', '2666.jpg', NULL, NULL, 'every_2_weeks', 'unknown', NULL, 'Bright indirect light, rotate weekly. Water every 1–2 weeks, let the top half of the soil dry. Well-draining pot, empty the saucer. Mist or group with other plants for humidity.', 'Latest photo (Dec 13) shows no visible problems: keep to the general routine — check the saucer is empty and give it a quarter turn.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = 'ff1366f5-f2f4-5205-9515-94714d7a2473');
UPDATE flora SET headline = 'Five leaflets, five elements, one lucky braid', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'every_2_weeks') WHERE id = 'ff1366f5-f2f4-5205-9515-94714d7a2473';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT 'ff1366f5-f2f4-5205-9515-94714d7a2473', '/flora/plantcare/img/2666.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = 'ff1366f5-f2f4-5205-9515-94714d7a2473' AND photo_url = '/flora/plantcare/img/2666.jpg');
UPDATE flora SET id = '35c391f5-b80c-5bb4-83d0-99b5fc628512' WHERE source_photo = '2667.jpg' AND id <> '35c391f5-b80c-5bb4-83d0-99b5fc628512';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '35c391f5-b80c-5bb4-83d0-99b5fc628512', 'Curly spider plant', 'Chlorophytum comosum ''Bonnie''', 'Corkscrew leaves, free babies, fresher air', '/flora/plantcare/img/2667.jpg', '2667.jpg', NULL, NULL, 'weekly', 'unknown', NULL, 'Bright indirect light. Keep lightly moist, water about weekly. Brown tips usually mean dry air or tap-water salts — use filtered/rain water and mist. Hang or elevate so the curls can trail.', 'Latest photo (Dec 13) shows no visible problems: keep to the general routine and watch the leaf tips for browning.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '35c391f5-b80c-5bb4-83d0-99b5fc628512');
UPDATE flora SET headline = 'Corkscrew leaves, free babies, fresher air', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'weekly') WHERE id = '35c391f5-b80c-5bb4-83d0-99b5fc628512';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '35c391f5-b80c-5bb4-83d0-99b5fc628512', '/flora/plantcare/img/2667.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '35c391f5-b80c-5bb4-83d0-99b5fc628512' AND photo_url = '/flora/plantcare/img/2667.jpg');
UPDATE flora SET id = '6d070d92-bb60-5113-a082-702b03ca621f' WHERE source_photo = '2668.jpg' AND id <> '6d070d92-bb60-5113-a082-702b03ca621f';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '6d070d92-bb60-5113-a082-702b03ca621f', 'Bromeliad', 'Guzmania', 'A Crown of Color With a Frog-Sized Cup', '/flora/plantcare/img/2668.jpg', '2668.jpg', NULL, NULL, 'weekly', 'unknown', NULL, 'Bright indirect light. Keep the central cup filled with fresh water, change it weekly. Water the soil sparingly, never soggy. The flower lasts months; after it fades, keep the plant for its pups.', 'Latest photo (Dec 13) shows it in flower with no visible problems: check the central cup has fresh water today.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '6d070d92-bb60-5113-a082-702b03ca621f');
UPDATE flora SET headline = 'A Crown of Color With a Frog-Sized Cup', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'weekly') WHERE id = '6d070d92-bb60-5113-a082-702b03ca621f';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '6d070d92-bb60-5113-a082-702b03ca621f', '/flora/plantcare/img/2668.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '6d070d92-bb60-5113-a082-702b03ca621f' AND photo_url = '/flora/plantcare/img/2668.jpg');
UPDATE flora SET id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe' WHERE source_photo = '2669.jpg' AND id <> '78973e7c-ff13-5a7c-8169-f90fecdb2efe';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '78973e7c-ff13-5a7c-8169-f90fecdb2efe', 'Christmas cactus', 'Schlumbergera', 'Stems in disguise, blooming on night shifts', '/flora/plantcare/img/2669.jpg', '2669.jpg', NULL, NULL, 'when_dry', 'unknown', NULL, 'Bright indirect light. Water when the top inch is dry. Cool nights and long, uninterrupted dark in fall trigger blooms.', 'Latest photo (Dec 13) shows a pink bud forming: do not move the plant while it is budding — buds drop with changes.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe');
UPDATE flora SET headline = 'Stems in disguise, blooming on night shifts', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'when_dry') WHERE id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '78973e7c-ff13-5a7c-8169-f90fecdb2efe', '/flora/plantcare/img/2669.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe' AND photo_url = '/flora/plantcare/img/2669.jpg');
UPDATE flora SET id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db' WHERE source_photo = '2670.jpg' AND id <> 'e8802b8d-04f4-587e-b56d-6bd4470f96db';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT 'e8802b8d-04f4-587e-b56d-6bd4470f96db', 'Calathea', 'Calathea / prayer plant', 'Folds Its Hands for a Purple Goodnight', '/flora/plantcare/img/2670.jpg', '2670.jpg', NULL, NULL, 'every_2_3_days', 'unknown', NULL, 'Medium to bright indirect light, never direct sun. Keep evenly moist with filtered or rain water, never let it dry out. High humidity — mist or stand on a pebble tray. Leaves fold up at night, that is normal.', 'Latest photo (Dec 13) shows no visible problems: keep the soil evenly moist and mist it.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db');
UPDATE flora SET headline = 'Folds Its Hands for a Purple Goodnight', light_note = COALESCE(light_note, NULL), water_frequency = COALESCE(water_frequency, 'every_2_3_days') WHERE id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT 'e8802b8d-04f4-587e-b56d-6bd4470f96db', '/flora/plantcare/img/2670.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db' AND photo_url = '/flora/plantcare/img/2670.jpg');
UPDATE flora SET id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9' WHERE source_photo = '2671.jpg' AND id <> '3d279e77-21d0-51ce-9d76-4d65c44f97c9';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '3d279e77-21d0-51ce-9d76-4d65c44f97c9', 'Palm', 'Areca / parlor palm', 'One tip per stem, no second chances', '/flora/plantcare/img/2671.jpg', '2671.jpg', 'aa89bb7d-9f1a-474a-be66-a293b6296db8', 'Floor plant near living-room windows', 'weekly', 'watch', 'One frond yellowing', 'Bright indirect light. Water about weekly, keep lightly moist, drain well. Mist fronds and check the undersides for spider mites. Remove only fully yellow fronds.', 'Latest photo (Dec 13) shows one frond yellowing: check the frond undersides for spider mites now, and cut that frond off only once it is fully yellow.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9');
UPDATE flora SET headline = 'One tip per stem, no second chances', light_note = COALESCE(light_note, 'Floor plant near living-room windows'), water_frequency = COALESCE(water_frequency, 'weekly') WHERE id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '3d279e77-21d0-51ce-9d76-4d65c44f97c9', '/flora/plantcare/img/2671.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9' AND photo_url = '/flora/plantcare/img/2671.jpg');
UPDATE flora SET id = '9dcb9408-9915-51bd-999a-6b850487b0e4' WHERE source_photo = '2672.jpg' AND id <> '9dcb9408-9915-51bd-999a-6b850487b0e4';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '9dcb9408-9915-51bd-999a-6b850487b0e4', 'Norfolk Island pine', 'Araucaria heterophylla', 'Count the tiers, count the years', '/flora/plantcare/img/2672.jpg', '2672.jpg', 'e25ea2ef-9f31-44e6-8453-b17476dc2a29', 'On the dining table, near windows', 'weekly', 'unknown', NULL, 'Bright light, a few hours of gentle sun. Water when the top inch is dry, never let it go fully dry. High humidity — dry indoor air drops needles. Rotate weekly.', 'Latest photo (Dec 13) shows it decorated with ornaments: take them off after the holidays so the tiers can spring back.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '9dcb9408-9915-51bd-999a-6b850487b0e4');
UPDATE flora SET headline = 'Count the tiers, count the years', light_note = COALESCE(light_note, 'On the dining table, near windows'), water_frequency = COALESCE(water_frequency, 'weekly') WHERE id = '9dcb9408-9915-51bd-999a-6b850487b0e4';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '9dcb9408-9915-51bd-999a-6b850487b0e4', '/flora/plantcare/img/2672.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '9dcb9408-9915-51bd-999a-6b850487b0e4' AND photo_url = '/flora/plantcare/img/2672.jpg');
UPDATE flora SET id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8' WHERE source_photo = '2673.jpg' AND id <> '38e28fc3-0a21-53f9-b7e3-444a89a7eca8';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT '38e28fc3-0a21-53f9-b7e3-444a89a7eca8', 'Monstera', 'Monstera deliciosa', 'It grows on you, holes and all', '/flora/plantcare/img/2673.jpg', '2673.jpg', 'aa89bb7d-9f1a-474a-be66-a293b6296db8', 'On the floor right by the living-room window', 'every_2_weeks', 'unknown', NULL, 'Bright indirect light. Water every 1–2 weeks, let the top 2 inches dry. Give it a pole or support to climb. Wipe the leaves monthly so they can take in light.', 'Latest photo (Dec 13) shows no visible problems: keep to the general routine — check it has a support to climb as it grows.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8');
UPDATE flora SET headline = 'It grows on you, holes and all', light_note = COALESCE(light_note, 'On the floor right by the living-room window'), water_frequency = COALESCE(water_frequency, 'every_2_weeks') WHERE id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT '38e28fc3-0a21-53f9-b7e3-444a89a7eca8', '/flora/plantcare/img/2673.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8' AND photo_url = '/flora/plantcare/img/2673.jpg');
UPDATE flora SET id = 'ed40509c-5740-54a2-bff9-af429c052dc6' WHERE source_photo = '2674.jpg' AND id <> 'ed40509c-5740-54a2-bff9-af429c052dc6';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT 'ed40509c-5740-54a2-bff9-af429c052dc6', 'Rubber plant', 'Ficus elastica', 'Red Carpet Arrival for Every New Leaf', '/flora/plantcare/img/2674.jpg', '2674.jpg', 'aa89bb7d-9f1a-474a-be66-a293b6296db8', 'On the living-room windowsill, direct sun', 'every_2_weeks', 'problem', 'Leaves drooping, soil looks dry, fallen leaves in the pot', 'Bright indirect light. Water every 1–2 weeks, let the soil mostly dry between waterings. Wipe leaves clean.', 'Latest photo (Dec 13) shows drooping leaves, dry-looking soil and fallen leaves in the pot: feel the soil now — if dry, water deeply and let it drain; clear the fallen leaves.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = 'ed40509c-5740-54a2-bff9-af429c052dc6');
UPDATE flora SET headline = 'Red Carpet Arrival for Every New Leaf', light_note = COALESCE(light_note, 'On the living-room windowsill, direct sun'), water_frequency = COALESCE(water_frequency, 'every_2_weeks') WHERE id = 'ed40509c-5740-54a2-bff9-af429c052dc6';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT 'ed40509c-5740-54a2-bff9-af429c052dc6', '/flora/plantcare/img/2674.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = 'ed40509c-5740-54a2-bff9-af429c052dc6' AND photo_url = '/flora/plantcare/img/2674.jpg');
UPDATE flora SET id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318' WHERE source_photo = '2675.jpg' AND id <> 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318', 'Succulents — tray', 'Mixed succulents', 'Sunscreen, spirals, and babies from a single leaf', '/flora/plantcare/img/2675.jpg', '2675.jpg', 'e25ea2ef-9f31-44e6-8453-b17476dc2a29', 'On the dining table, bright room', 'when_dry', 'unknown', NULL, 'Brightest light available, direct sun is fine. Water sparingly, every 2–3 weeks, and only when fully dry. Drainage is essential — never leave them sitting in water.', 'Latest photo (Dec 13) shows no visible problems: no action needed now — water only once the soil is fully dry.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318');
UPDATE flora SET headline = 'Sunscreen, spirals, and babies from a single leaf', light_note = COALESCE(light_note, 'On the dining table, bright room'), water_frequency = COALESCE(water_frequency, 'when_dry') WHERE id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318', '/flora/plantcare/img/2675.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318' AND photo_url = '/flora/plantcare/img/2675.jpg');
UPDATE flora SET id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a' WHERE source_photo = '2676.jpg' AND id <> 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a';
INSERT INTO flora (id, name, species, headline, photo_url, source_photo, space_id, light_note, water_frequency, health_status, problem_notes, general_notes, ongoing_care) SELECT 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a', 'Succulents — pencil cactus mix', 'Mixed succulents / Euphorbia tirucalli', 'Not your average stick in the mud', '/flora/plantcare/img/2676.jpg', '2676.jpg', 'aa89bb7d-9f1a-474a-be66-a293b6296db8', 'On the living-room glass coffee table, bright', 'when_dry', 'unknown', NULL, 'Bright direct light. Water sparingly, every 2–3 weeks, less in winter. Handle the pencil cactus with gloves — its milky sap irritates skin. Keep in a free-draining pot.', 'Latest photo (Dec 13) shows no visible problems: no action needed now — it is winter, so water even less often.' WHERE NOT EXISTS (SELECT 1 FROM flora WHERE id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a');
UPDATE flora SET headline = 'Not your average stick in the mud', light_note = COALESCE(light_note, 'On the living-room glass coffee table, bright'), water_frequency = COALESCE(water_frequency, 'when_dry') WHERE id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a';
INSERT INTO flora_photos (flora_id, photo_url, source, added_by_name, taken_at) SELECT 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a', '/flora/plantcare/img/2676.jpg', 'user', 'Amber Coleman', timestamptz '2026-12-13 12:00:00-06' WHERE NOT EXISTS (SELECT 1 FROM flora_photos WHERE flora_id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a' AND photo_url = '/flora/plantcare/img/2676.jpg');

-- ---- 2026-12-18: care plan split + last watered (idempotent) ------------------
-- Prescription for Care -> General notes (species care) + Ongoing care (from the latest photo).
-- Seed plants take the reviewed split from data/plants.json; other plants keep their old
-- prescription as Ongoing care and get General notes from a seed plant of the same species
-- (else the old text), so no plant is left with an empty section.
UPDATE flora SET general_notes = 'Bright indirect light. Water when the top inch of soil is dry, about weekly. Feed monthly in spring/summer. Trim long vines to keep it full; cuttings root in water.' WHERE id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows a few yellowing leaves: feel the soil before watering and water only once the top inch is dry; pinch off fully yellow leaves.' WHERE id = '8c2166b5-be1a-55f5-8f8f-a05d370b203a' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light, rotate weekly. Water every 1–2 weeks, let the top half of the soil dry. Well-draining pot, empty the saucer. Mist or group with other plants for humidity.' WHERE id = 'ff1366f5-f2f4-5205-9515-94714d7a2473' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: keep to the general routine — check the saucer is empty and give it a quarter turn.' WHERE id = 'ff1366f5-f2f4-5205-9515-94714d7a2473' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Keep lightly moist, water about weekly. Brown tips usually mean dry air or tap-water salts — use filtered/rain water and mist. Hang or elevate so the curls can trail.' WHERE id = '35c391f5-b80c-5bb4-83d0-99b5fc628512' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: keep to the general routine and watch the leaf tips for browning.' WHERE id = '35c391f5-b80c-5bb4-83d0-99b5fc628512' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Keep the central cup filled with fresh water, change it weekly. Water the soil sparingly, never soggy. The flower lasts months; after it fades, keep the plant for its pups.' WHERE id = '6d070d92-bb60-5113-a082-702b03ca621f' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows it in flower with no visible problems: check the central cup has fresh water today.' WHERE id = '6d070d92-bb60-5113-a082-702b03ca621f' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Water when the top inch is dry. Cool nights and long, uninterrupted dark in fall trigger blooms.' WHERE id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows a pink bud forming: do not move the plant while it is budding — buds drop with changes.' WHERE id = '78973e7c-ff13-5a7c-8169-f90fecdb2efe' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Medium to bright indirect light, never direct sun. Keep evenly moist with filtered or rain water, never let it dry out. High humidity — mist or stand on a pebble tray. Leaves fold up at night, that is normal.' WHERE id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: keep the soil evenly moist and mist it.' WHERE id = 'e8802b8d-04f4-587e-b56d-6bd4470f96db' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Water about weekly, keep lightly moist, drain well. Mist fronds and check the undersides for spider mites. Remove only fully yellow fronds.' WHERE id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows one frond yellowing: check the frond undersides for spider mites now, and cut that frond off only once it is fully yellow.' WHERE id = '3d279e77-21d0-51ce-9d76-4d65c44f97c9' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright light, a few hours of gentle sun. Water when the top inch is dry, never let it go fully dry. High humidity — dry indoor air drops needles. Rotate weekly.' WHERE id = '9dcb9408-9915-51bd-999a-6b850487b0e4' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows it decorated with ornaments: take them off after the holidays so the tiers can spring back.' WHERE id = '9dcb9408-9915-51bd-999a-6b850487b0e4' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Water every 1–2 weeks, let the top 2 inches dry. Give it a pole or support to climb. Wipe the leaves monthly so they can take in light.' WHERE id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: keep to the general routine — check it has a support to climb as it grows.' WHERE id = '38e28fc3-0a21-53f9-b7e3-444a89a7eca8' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright indirect light. Water every 1–2 weeks, let the soil mostly dry between waterings. Wipe leaves clean.' WHERE id = 'ed40509c-5740-54a2-bff9-af429c052dc6' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows drooping leaves, dry-looking soil and fallen leaves in the pot: feel the soil now — if dry, water deeply and let it drain; clear the fallen leaves.' WHERE id = 'ed40509c-5740-54a2-bff9-af429c052dc6' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Brightest light available, direct sun is fine. Water sparingly, every 2–3 weeks, and only when fully dry. Drainage is essential — never leave them sitting in water.' WHERE id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: no action needed now — water only once the soil is fully dry.' WHERE id = 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318' AND ongoing_care IS NULL;
UPDATE flora SET general_notes = 'Bright direct light. Water sparingly, every 2–3 weeks, less in winter. Handle the pencil cactus with gloves — its milky sap irritates skin. Keep in a free-draining pot.' WHERE id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a' AND general_notes IS NULL;
UPDATE flora SET ongoing_care = 'Latest photo (Dec 13) shows no visible problems: no action needed now — it is winter, so water even less often.' WHERE id = 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a' AND ongoing_care IS NULL;
UPDATE flora f SET general_notes = COALESCE((SELECT s.general_notes FROM flora s WHERE s.species = f.species AND s.source_photo IS NOT NULL AND s.general_notes IS NOT NULL LIMIT 1), f.prescription, 'No general notes yet.') WHERE general_notes IS NULL;
UPDATE flora SET ongoing_care = COALESCE(prescription, 'Waiting for the first photo look.') WHERE ongoing_care IS NULL;
-- Last watered comes only from recorded waterings (action = 'watered'); anything else is 'not known'.
UPDATE flora f SET last_watered_on = w.on_day, next_water_due_on = w.on_day + CASE f.water_frequency WHEN 'daily' THEN 1 WHEN 'every_2_3_days' THEN 2 WHEN 'weekly' THEN 7 WHEN 'every_2_weeks' THEN 14 ELSE 7 END
  FROM (SELECT flora_id, max(created_at)::date AS on_day FROM flora_care_log WHERE action = 'watered' GROUP BY flora_id) w WHERE w.flora_id = f.id;
UPDATE flora f SET last_watered_on = NULL, next_water_due_on = NULL
  WHERE NOT EXISTS (SELECT 1 FROM flora_care_log l WHERE l.flora_id = f.id AND l.action = 'watered') AND (last_watered_on IS NOT NULL OR next_water_due_on IS NOT NULL);
-- Per-person last-interacted room (read-only view over the append-only care log; the app
-- computes the same thing from the rows it lists — Flora.lastRoom).
CREATE OR REPLACE VIEW flora_user_last_room AS
  SELECT DISTINCT ON (l.created_by) l.created_by AS user_key, f.space_id, l.flora_id, l.action, l.created_at AS at
    FROM flora_care_log l JOIN flora f ON f.id = l.flora_id
   WHERE l.created_by IS NOT NULL AND l.action IN ('selected','note','photo','watered')
   ORDER BY l.created_by, l.created_at DESC;
