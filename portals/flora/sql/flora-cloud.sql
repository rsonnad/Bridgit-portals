-- Flora (Plant Care) — cloud store changes for the AlpacApps Supabase project.
-- Run AFTER the FLORA sections of alpacapps supabase-migrations.sql.
-- What it does:
--   1. Adds the columns the portal writes (photo-first: a plant needs no name).
--   2. Makes the three ledgers insert-only for clients; `flora` current state is
--      derived from inserts by triggers (clients never update it).
--   3. Gives the 12 seed plants the portal's stable ids (data/plants.json), so
--      rows written by any device line up with the same plants.
-- Idempotent: safe to run twice.
BEGIN;

-- 1. Columns ------------------------------------------------------------------
ALTER TABLE public.flora ALTER COLUMN name DROP NOT NULL;
ALTER TABLE public.flora ADD COLUMN IF NOT EXISTS headline TEXT;
ALTER TABLE public.flora ADD COLUMN IF NOT EXISTS light_note TEXT;
ALTER TABLE public.flora ADD COLUMN IF NOT EXISTS prescription TEXT;
ALTER TABLE public.flora ADD COLUMN IF NOT EXISTS created_by TEXT;

ALTER TABLE public.flora_care_log ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE public.flora_care_log ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE public.flora_care_log DROP CONSTRAINT IF EXISTS flora_care_log_action_check;
ALTER TABLE public.flora_care_log ADD CONSTRAINT flora_care_log_action_check CHECK (action IN (
  'note', 'problem', 'photo', 'watered', 'moved', 'checked', 'treated', 'camera_check',
  'reassess_requested', 'prescription', 'identified', 'light_note', 'settings'));

-- 2. Foreign keys follow a plant's id change (needed for step 4 only) ----------
ALTER TABLE public.flora_location_history DROP CONSTRAINT IF EXISTS flora_location_history_flora_id_fkey;
ALTER TABLE public.flora_location_history ADD CONSTRAINT flora_location_history_flora_id_fkey
  FOREIGN KEY (flora_id) REFERENCES public.flora(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public.flora_care_log DROP CONSTRAINT IF EXISTS flora_care_log_flora_id_fkey;
ALTER TABLE public.flora_care_log ADD CONSTRAINT flora_care_log_flora_id_fkey
  FOREIGN KEY (flora_id) REFERENCES public.flora(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public.flora_photos DROP CONSTRAINT IF EXISTS flora_photos_flora_id_fkey;
ALTER TABLE public.flora_photos ADD CONSTRAINT flora_photos_flora_id_fkey
  FOREIGN KEY (flora_id) REFERENCES public.flora(id) ON UPDATE CASCADE ON DELETE CASCADE;

-- 3. Derived current state ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.flora_water_days(freq TEXT) RETURNS INT
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE freq WHEN 'daily' THEN 1 WHEN 'every_2_3_days' THEN 2 WHEN 'weekly' THEN 7
                   WHEN 'every_2_weeks' THEN 14 WHEN 'when_dry' THEN 7 ELSE 7 END
$$;

CREATE OR REPLACE FUNCTION public.flora_apply_care_log() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d JSONB := COALESCE(NEW.details, '{}'::jsonb);
BEGIN
  CASE NEW.action
    WHEN 'watered' THEN
      UPDATE flora SET last_watered_on = NEW.created_at::date,
        next_water_due_on = NEW.created_at::date + flora_water_days(water_frequency), updated_at = now()
      WHERE id = NEW.flora_id;
    WHEN 'problem' THEN
      UPDATE flora SET problem_notes = NEW.note,
        health_status = CASE WHEN health_status = 'problem' THEN 'problem' ELSE 'watch' END, updated_at = now()
      WHERE id = NEW.flora_id;
    WHEN 'prescription' THEN
      UPDATE flora SET prescription = COALESCE(d->>'text', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
    WHEN 'identified' THEN
      UPDATE flora SET name = COALESCE(d->>'name', name), species = COALESCE(d->>'species', species),
        headline = COALESCE(d->>'headline', headline), updated_at = now() WHERE id = NEW.flora_id;
    WHEN 'light_note' THEN
      UPDATE flora SET light_note = COALESCE(d->>'light_note', NEW.note), updated_at = now() WHERE id = NEW.flora_id;
    WHEN 'checked' THEN
      UPDATE flora SET health_status = COALESCE(NULLIF(d->>'health', 'ok'), CASE WHEN d->>'health' = 'ok' THEN 'healthy' END, health_status),
        updated_at = now() WHERE id = NEW.flora_id;
    WHEN 'camera_check' THEN
      UPDATE flora SET last_camera_check_at = NEW.created_at, last_camera_note = NEW.note,
        health_status = COALESCE(d->>'health', health_status), updated_at = now() WHERE id = NEW.flora_id;
    WHEN 'settings' THEN
      UPDATE flora SET
        water_frequency = CASE WHEN d ? 'water_frequency' THEN d->>'water_frequency' ELSE water_frequency END,
        remind_email = CASE WHEN d ? 'remind_email' THEN d->>'remind_email' ELSE remind_email END,
        updated_at = now() WHERE id = NEW.flora_id;
    ELSE NULL;
  END CASE;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS flora_care_log_apply ON public.flora_care_log;
CREATE TRIGGER flora_care_log_apply AFTER INSERT ON public.flora_care_log
  FOR EACH ROW EXECUTE FUNCTION public.flora_apply_care_log();

CREATE OR REPLACE FUNCTION public.flora_apply_move() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE flora SET space_id = NEW.to_space_id, updated_at = now() WHERE id = NEW.flora_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS flora_location_apply ON public.flora_location_history;
CREATE TRIGGER flora_location_apply AFTER INSERT ON public.flora_location_history
  FOR EACH ROW EXECUTE FUNCTION public.flora_apply_move();

CREATE OR REPLACE FUNCTION public.flora_apply_photo() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE flora SET photo_url = NEW.photo_url, updated_at = now()
  WHERE id = NEW.flora_id AND NOT EXISTS (
    SELECT 1 FROM flora_photos p WHERE p.flora_id = NEW.flora_id AND p.taken_at > NEW.taken_at);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS flora_photos_apply ON public.flora_photos;
CREATE TRIGGER flora_photos_apply AFTER INSERT ON public.flora_photos
  FOR EACH ROW EXECUTE FUNCTION public.flora_apply_photo();

-- Insert-only policies: anyone may read; staff may insert; nobody updates or
-- deletes ledger rows through the API (triggers above run as the owner).
DROP POLICY IF EXISTS "Staff can modify flora" ON public.flora;
DROP POLICY IF EXISTS "Staff can insert flora" ON public.flora;
CREATE POLICY "Staff can insert flora" ON public.flora FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
DROP POLICY IF EXISTS "Staff can modify flora location history" ON public.flora_location_history;
DROP POLICY IF EXISTS "Staff can insert flora location history" ON public.flora_location_history;
CREATE POLICY "Staff can insert flora location history" ON public.flora_location_history FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
DROP POLICY IF EXISTS "Staff can modify flora care log" ON public.flora_care_log;
DROP POLICY IF EXISTS "Staff can insert flora care log" ON public.flora_care_log;
CREATE POLICY "Staff can insert flora care log" ON public.flora_care_log FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));
DROP POLICY IF EXISTS "flora_photos staff write" ON public.flora_photos;
DROP POLICY IF EXISTS "flora_photos staff insert" ON public.flora_photos;
CREATE POLICY "flora_photos staff insert" ON public.flora_photos FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM app_users WHERE auth_user_id = auth.uid()));

-- 4. Stable ids for the 12 seed plants (match portals/flora/data/plants.json) --
UPDATE public.flora f SET id = s.id::uuid, headline = COALESCE(f.headline, s.headline), light_note = COALESCE(f.light_note, NULLIF(s.light_note, ''))
FROM (VALUES
  ('2665.jpg', '8c2166b5-be1a-55f5-8f8f-a05d370b203a', 'Money Grows on This Vine', ''),
  ('2666.jpg', 'ff1366f5-f2f4-5205-9515-94714d7a2473', 'Five leaflets, five elements, one lucky braid', ''),
  ('2667.jpg', '35c391f5-b80c-5bb4-83d0-99b5fc628512', 'Corkscrew leaves, free babies, fresher air', ''),
  ('2668.jpg', '6d070d92-bb60-5113-a082-702b03ca621f', 'A Crown of Color With a Frog-Sized Cup', ''),
  ('2669.jpg', '78973e7c-ff13-5a7c-8169-f90fecdb2efe', 'Stems in disguise, blooming on night shifts', ''),
  ('2670.jpg', 'e8802b8d-04f4-587e-b56d-6bd4470f96db', 'Folds Its Hands for a Purple Goodnight', ''),
  ('2671.jpg', '3d279e77-21d0-51ce-9d76-4d65c44f97c9', 'One tip per stem, no second chances', 'Floor plant near living-room windows'),
  ('2672.jpg', '9dcb9408-9915-51bd-999a-6b850487b0e4', 'Count the tiers, count the years', 'On the dining table, near windows'),
  ('2673.jpg', '38e28fc3-0a21-53f9-b7e3-444a89a7eca8', 'It grows on you, holes and all', 'On the floor right by the living-room window'),
  ('2674.jpg', 'ed40509c-5740-54a2-bff9-af429c052dc6', 'Red Carpet Arrival for Every New Leaf', 'On the living-room windowsill, direct sun'),
  ('2675.jpg', 'f92174b2-9e0d-5815-b4e3-13e9f4fb6318', 'Sunscreen, spirals, and babies from a single leaf', 'On the dining table, bright room'),
  ('2676.jpg', 'b35e1d82-ac7b-5393-bbfc-144e26f81d2a', 'Not your average stick in the mud', 'On the living-room glass coffee table, bright')
) AS s(source_photo, id, headline, light_note)
WHERE f.source_photo = s.source_photo AND f.id <> s.id::uuid
  AND NOT EXISTS (SELECT 1 FROM public.flora x WHERE x.id = s.id::uuid);

COMMIT;
