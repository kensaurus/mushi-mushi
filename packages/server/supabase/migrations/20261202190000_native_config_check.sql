-- =============================================================================
-- ADR 0086: the native config check.
--
-- vuln-watch's daily pass reads each app's capacitor.config.* and the npm
-- tarballs of its installed Capacitor plugins, and files a `native_config`
-- report for a key the installed plugin never reads (glot.it, 2026-12-02:
-- plugins.GoogleAuth.serverClientId was never read on Android, so native
-- Google sign-in failed with ApiException 10 for three weeks).
--
--   1. native_plugin_facts: what one published package version reads from the
--      app config, per platform. A published version never changes, so a row
--      is never refetched; `facts_version` changes when the extraction does.
--      Public package facts only, no project data: service role only.
--   2. reports.source gains 'native_config' (append-only, as 20261127140000).
--   3. One open native_config report per app and pattern_key (plugin + key).
--
-- Verify after applying:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'reports_source_check';
--     -- includes 'native_config'
--   SELECT indexname FROM pg_indexes WHERE indexname = 'reports_native_config_open_pattern_uniq';
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.native_plugin_facts (
  package_name  text        NOT NULL CHECK (char_length(package_name) BETWEEN 1 AND 214),
  version       text        NOT NULL CHECK (char_length(version) BETWEEN 1 AND 128),
  facts_version integer     NOT NULL,
  facts         jsonb,
  error         text        CHECK (error IS NULL OR char_length(error) <= 400),
  analyzed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (package_name, version, facts_version),
  CHECK ((facts IS NULL) <> (error IS NULL))
);

COMMENT ON TABLE public.native_plugin_facts IS
  'ADR 0086: config keys a published Capacitor plugin version reads, per platform, from its npm tarball. Cached by name@version; error rows are retried after 7 days.';

ALTER TABLE public.native_plugin_facts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.native_plugin_facts FROM anon, authenticated;

-- ── reports.source: append 'native_config' ─────────────────────────────────
DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['native_config'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.reports'::regclass
     AND conname = 'reports_source_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'reports_source_check not found; refusing to guess the allowed sources';
  END IF;

  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_vals
    FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_vals IS NULL OR array_length(v_vals, 1) = 0 THEN
    RAISE EXCEPTION 'could not read the values of reports_source_check: %', v_def;
  END IF;
  IF v_add <@ v_vals THEN
    RETURN;
  END IF;

  EXECUTE 'ALTER TABLE public.reports DROP CONSTRAINT reports_source_check';
  EXECUTE format(
    'ALTER TABLE public.reports ADD CONSTRAINT reports_source_check CHECK (source IN (%s))',
    (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM (SELECT DISTINCT unnest(v_vals || v_add) AS x) u)
  );
END $$;

-- One open report per plugin + key; two overlapping runs settle here.
CREATE UNIQUE INDEX IF NOT EXISTS reports_native_config_open_pattern_uniq
  ON public.reports (project_id, pattern_key)
  WHERE source = 'native_config'
    AND pattern_key IS NOT NULL
    AND parent_report_id IS NULL
    AND status IN ('new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress');
