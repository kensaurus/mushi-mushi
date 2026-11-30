-- =============================================================================
-- 20261130233000_ux_run_provenance
--
-- Screens (ADR 0073 amendment, 2026-11-30): every check records which build
-- its screens show. The owner asked "how do we know if the screen is based on
-- what version? what apk or what build?"; until now a run kept only a
-- free-text device and the upload time.
--
--   ux_runs.app_version    the app's own version name ("1.117.0")
--   ux_runs.build_number   its build number / versionCode ("1117")
--   ux_runs.ota_id         an over-the-air bundle id, when the app takes them ("ota.429")
--   ux_runs.commit_sha     the commit the build came from
--   ux_runs.env_url        the web address the screens were taken on
--   ux_runs.captured_at    when the screens were taken (started_at is the upload)
--   ux_runs.os_version     "Android 15", "iOS 18.2"
--   ux_runs.device_model   "Pixel 8", "sdk_gphone64_x86_64"
--
-- Filled by POST /v1/ux/captures (the console, `mushi-ux upload --app-version
-- --build --ota --commit`, the MCP tool, the capture templates) and by a
-- scorecard sync that sends them. Shown on the Screens check line, Past
-- checks and the compare header.
--
-- ADDITIVE and idempotent: nullable columns only, no backfill. Apply BEFORE
-- deploying api / api-ext (GET …/ux-scorecard selects these columns).
--
-- Verify after apply:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'ux_runs'
--      and column_name in ('app_version', 'build_number', 'ota_id', 'commit_sha',
--                          'env_url', 'captured_at', 'os_version', 'device_model');   -- 8 rows
-- =============================================================================

ALTER TABLE public.ux_runs
  ADD COLUMN IF NOT EXISTS app_version text
    CONSTRAINT ux_runs_app_version_check CHECK (app_version IS NULL OR char_length(app_version) BETWEEN 1 AND 40),
  ADD COLUMN IF NOT EXISTS build_number text
    CONSTRAINT ux_runs_build_number_check CHECK (build_number IS NULL OR char_length(build_number) BETWEEN 1 AND 40),
  ADD COLUMN IF NOT EXISTS ota_id text
    CONSTRAINT ux_runs_ota_id_check CHECK (ota_id IS NULL OR char_length(ota_id) BETWEEN 1 AND 80),
  ADD COLUMN IF NOT EXISTS commit_sha text
    CONSTRAINT ux_runs_commit_sha_check CHECK (commit_sha IS NULL OR commit_sha ~ '^[0-9a-f]{7,40}$'),
  ADD COLUMN IF NOT EXISTS env_url text
    CONSTRAINT ux_runs_env_url_check CHECK (env_url IS NULL OR (char_length(env_url) <= 500 AND env_url ~ '^https?://')),
  ADD COLUMN IF NOT EXISTS captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS os_version text
    CONSTRAINT ux_runs_os_version_check CHECK (os_version IS NULL OR char_length(os_version) BETWEEN 1 AND 60),
  ADD COLUMN IF NOT EXISTS device_model text
    CONSTRAINT ux_runs_device_model_check CHECK (device_model IS NULL OR char_length(device_model) BETWEEN 1 AND 120);

COMMENT ON COLUMN public.ux_runs.app_version IS 'Screens: the app version the captured screens show ("1.117.0"). Null when the capture did not say.';
COMMENT ON COLUMN public.ux_runs.build_number IS 'Screens: the build number or Android versionCode of the captured build.';
COMMENT ON COLUMN public.ux_runs.ota_id IS 'Screens: the over-the-air bundle id the captured app ran, when it takes OTA updates.';
COMMENT ON COLUMN public.ux_runs.commit_sha IS 'Screens: the commit the captured build came from (lower-case hex, 7 to 40).';
COMMENT ON COLUMN public.ux_runs.env_url IS 'Screens: the web address the screens were captured on (http or https).';
COMMENT ON COLUMN public.ux_runs.captured_at IS 'Screens: when the screens were taken; started_at is when they were uploaded.';
COMMENT ON COLUMN public.ux_runs.os_version IS 'Screens: the operating system of the capture device ("Android 15", "iOS 18.2").';
COMMENT ON COLUMN public.ux_runs.device_model IS 'Screens: the capture device model ("Pixel 8"); device stays the free text the person typed.';
