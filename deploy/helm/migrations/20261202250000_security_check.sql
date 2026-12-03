-- =============================================================================
-- ADR 0095: the security check for Supabase apps.
--
-- "Scan now" (console, MCP run_security_check) and a daily re-test read the
-- connected Supabase project's catalog read-only, run read-only live tests
-- against it, and file one `security_check` report per finding. A finding
-- closes only when a re-test proves it gone ("Closed, proven").
--
--   1. reports.source gains 'security_check' (append-only, as 20261202190000).
--   2. One open security_check report per app and pattern_key (rule + target).
--   3. security_check_leases + claim/release: one run per app at a time
--      (the vuln_watch_leases pattern, 20261022120346).
--   4. security_check_runs: each run's summary (counts, column names, hashes;
--      never row contents), read by the console through the API.
--   5. security_check_settings: per-app overrides (rules turned off, targets
--      accepted), whether live tests run, the publishable key, and the two
--      opt-in test logins as Vault refs only.
--   6. Daily re-test at 05:40 UTC (merged fixes waiting for proof).
--
-- Every table is service role only: the console and MCP reach them through
-- the API, which checks project membership.
--
-- Verify after applying:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'reports_source_check';
--     -- includes 'security_check'
--   SELECT indexname FROM pg_indexes WHERE indexname = 'reports_security_check_open_pattern_uniq';
--   SELECT has_function_privilege('anon', 'public.security_check_claim(uuid,integer)', 'EXECUTE');  -- false
--   SELECT jobname FROM cron.job WHERE jobname = 'mushi-security-check';
-- =============================================================================

-- ── 1. reports.source: append 'security_check' ───────────────────────────────
DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['security_check'];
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

-- ── 2. One open report per rule + target ─────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS reports_security_check_open_pattern_uniq
  ON public.reports (project_id, pattern_key)
  WHERE source = 'security_check'
    AND pattern_key IS NOT NULL
    AND parent_report_id IS NULL
    AND status IN ('new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress');

-- ── 3. One run per app at a time ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.security_check_leases (
  project_id     uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  run_id         uuid NOT NULL,
  claimed_at     timestamptz NOT NULL DEFAULT now(),
  claimed_until  timestamptz NOT NULL
);

COMMENT ON TABLE public.security_check_leases IS
  'ADR 0095: the security check run that holds a project, until it ends (row deleted) or claimed_until passes. Written only through security_check_claim / security_check_release (service role).';

ALTER TABLE public.security_check_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_check_leases FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.security_check_claim(p_project_id uuid, p_ttl_seconds integer)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.security_check_leases AS l (project_id, run_id, claimed_at, claimed_until)
  VALUES (p_project_id, gen_random_uuid(), now(), now() + make_interval(secs => greatest(60, least(p_ttl_seconds, 3600))))
  ON CONFLICT (project_id) DO UPDATE
    SET run_id = excluded.run_id, claimed_at = excluded.claimed_at, claimed_until = excluded.claimed_until
    WHERE l.claimed_until < now()
  RETURNING run_id
$$;

CREATE OR REPLACE FUNCTION public.security_check_release(p_project_id uuid, p_run_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM public.security_check_leases WHERE project_id = p_project_id AND run_id = p_run_id
$$;

REVOKE ALL ON FUNCTION public.security_check_claim(uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_check_release(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_check_claim(uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_check_release(uuid, uuid) TO service_role;

-- ── 4. Runs ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.security_check_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  trigger      text NOT NULL CHECK (trigger IN ('manual', 'mcp', 'cron', 'fix_merged', 'verify_fix')),
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'not_connected', 'error')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(summary::text) <= 262144),
  error        text CHECK (error IS NULL OR char_length(error) <= 400)
);

CREATE INDEX IF NOT EXISTS security_check_runs_project_started_idx
  ON public.security_check_runs (project_id, started_at DESC);

COMMENT ON TABLE public.security_check_runs IS
  'ADR 0095: one security check run of an app. summary holds checks run and not run, findings with their catalog facts and live-test evidence (status, counts, column names, sha256 of the response). Never row contents, keys or logins.';

ALTER TABLE public.security_check_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_check_runs FROM anon, authenticated;

-- ── 5. Per-app settings ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.security_check_settings (
  project_id            uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  -- { rules: { <ruleId>: { enabled, severity, reason } }, accepted: [{ target, reason }] }
  overrides             jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(overrides::text) <= 65536),
  live_tests            boolean NOT NULL DEFAULT true,
  -- The publishable (anon) key, when the connected token cannot read it. Public by design;
  -- the API refuses a secret key here.
  public_key            text CHECK (public_key IS NULL OR char_length(public_key) <= 2000),
  test_a_email_ref      text CHECK (test_a_email_ref IS NULL OR test_a_email_ref LIKE 'vault://%'),
  test_a_password_ref   text CHECK (test_a_password_ref IS NULL OR test_a_password_ref LIKE 'vault://%'),
  test_b_email_ref      text CHECK (test_b_email_ref IS NULL OR test_b_email_ref LIKE 'vault://%'),
  test_b_password_ref   text CHECK (test_b_password_ref IS NULL OR test_b_password_ref LIKE 'vault://%'),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid
);

COMMENT ON TABLE public.security_check_settings IS
  'ADR 0095: an app''s security check choices. Overrides never close a finding. Test logins are Vault refs (vault://mushi/integration/<project>/security-check/...), never plaintext.';

ALTER TABLE public.security_check_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_check_settings FROM anon, authenticated;

-- ── 6. Daily re-test ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-security-check schedule';
    RETURN;
  END IF;
  IF to_regprocedure('mushi.cron_http_post(text,jsonb,integer)') IS NULL THEN
    RAISE NOTICE 'mushi.cron_http_post missing; skipping mushi-security-check schedule';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobname)
     FROM cron.job
    WHERE jobname = 'mushi-security-check';

  PERFORM cron.schedule(
    'mushi-security-check',
    '40 5 * * *',
    $cron$select mushi.cron_http_post('security-check', jsonb_build_object('trigger', 'cron'));$cron$
  );
END $$;
