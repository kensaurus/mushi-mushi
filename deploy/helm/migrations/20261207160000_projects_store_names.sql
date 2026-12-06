-- =============================================================================
-- Migration: projects.store_names / name_follows_store
-- =============================================================================
-- APPLY ORDER: ADDITIVE. Apply BEFORE deploying `api`. The projects list,
-- the PATCH rename route and the icon refresh select these columns once
-- `api` ships, so deploying first would fail those reads.
--
-- Owner, 2026-12-06: "shouldnt mushi console have the feature or option to
-- update the name automaticaly? is it hard coded?" after the app "help her
-- take photo" was renamed "Cheezu" in the stores. ADR 0126.
-- _shared/app-icon.ts already reads each app's App Store and Google Play
-- listing once a day for its icon; it now also keeps each store's title:
--
--   store_names         last title seen per store, with the listing it came
--                       from: {"app_store": {"id", "storefront", "title"},
--                       "google_play": {"id", "title"}}. NULL = never read.
--   name_follows_store  when true, a store title that changes renames the
--                       project to its short form ("Cheezu – Disposable
--                       Camera" → "Cheezu"), audited as settings.updated
--                       with source 'store'. Off by default: Mushi is
--                       multi-tenant and never renames an app on its own.
--
-- No new table, so no new RLS: projects keeps its existing policies. The
-- service role writes these columns from the api function.
--
-- Verification (after apply):
--   SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'projects'
--     AND column_name IN ('store_names', 'name_follows_store');
--   -- expect store_names jsonb nullable; name_follows_store boolean NOT NULL default false
-- =============================================================================

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS store_names jsonb,
  ADD COLUMN IF NOT EXISTS name_follows_store boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_store_names_object_check'
  ) THEN
    ALTER TABLE public.projects
      ADD CONSTRAINT projects_store_names_object_check
      CHECK (store_names IS NULL OR jsonb_typeof(store_names) = 'object');
  END IF;
END $$;

COMMENT ON COLUMN public.projects.store_names IS
  'Last App Store / Google Play title seen per store, with the app id (and App Store storefront) it was read from; written by _shared/app-icon.ts. NULL = never read. ADR 0126.';
COMMENT ON COLUMN public.projects.name_follows_store IS
  'When true, a changed store title renames the project to its short form (audited, source store). Off by default. ADR 0126.';
