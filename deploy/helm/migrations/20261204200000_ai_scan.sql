-- =============================================================================
-- ADR 0101: the AI and agents scan, on the Security page.
--
-- Agent skills and rules, MCP server configs and tool descriptions, and the
-- source files that call a model are scanned with fixed rules (no model):
-- by the Mushi CLI in the app's own repo or CI (`mushi security scan --push`),
-- or from the connected GitHub repo ("Scan now", MCP run_ai_scan, and again
-- after an ai_scan fix merges). Facts at medium or above become `ai_scan`
-- reports; guesses and low findings are listed on the page only.
--
--   1. reports.source gains 'ai_scan' (append-only, as 20261202250000).
--   2. One open ai_scan report per app and pattern_key (rule + file + label).
--   3. ai_scan_runs: each run's summary (counts, completeness per scanner,
--      findings as rule, file, line and a fixed label; never file text).
--   4. ai_scan_settings: per-app overrides (rules turned off, findings
--      accepted as meant to be this way) and the approved MCP tool pins.
--
-- Every table is service role only: the console, the CLI and MCP reach them
-- through the API, which checks project membership.
--
-- Verify after applying:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'reports_source_check';
--     -- includes 'ai_scan'
--   SELECT indexname FROM pg_indexes WHERE indexname = 'reports_ai_scan_open_pattern_uniq';
--   SELECT relrowsecurity FROM pg_class WHERE oid IN ('public.ai_scan_runs'::regclass, 'public.ai_scan_settings'::regclass);
--     -- true, true
--   SELECT has_table_privilege('anon', 'public.ai_scan_runs', 'SELECT');           -- false
--   SELECT has_table_privilege('authenticated', 'public.ai_scan_settings', 'SELECT'); -- false
-- =============================================================================

-- ── 1. reports.source: append 'ai_scan' ──────────────────────────────────────
DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['ai_scan'];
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

-- ── 2. One open report per rule + file + label ───────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS reports_ai_scan_open_pattern_uniq
  ON public.reports (project_id, pattern_key)
  WHERE source = 'ai_scan'
    AND pattern_key IS NOT NULL
    AND parent_report_id IS NULL
    AND status IN ('new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress');

-- ── 3. Runs ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_scan_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  origin       text NOT NULL CHECK (origin IN ('cli', 'github')),
  trigger      text NOT NULL CHECK (trigger IN ('push', 'manual', 'mcp', 'fix_merged')),
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'not_connected', 'error')),
  commit_sha   text CHECK (commit_sha IS NULL OR commit_sha ~ '^[0-9a-fA-F]{7,64}$'),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(summary::text) <= 262144),
  error        text CHECK (error IS NULL OR char_length(error) <= 400)
);

CREATE INDEX IF NOT EXISTS ai_scan_runs_project_started_idx
  ON public.ai_scan_runs (project_id, started_at DESC);

COMMENT ON TABLE public.ai_scan_runs IS
  'ADR 0101: one AI and agents scan of an app (CLI push or GitHub read). summary holds counts, which scanners read everything, findings as rule + file + line + a fixed label, MCP tool hashes, and what did not run. Never file text, keys or tool descriptions.';

ALTER TABLE public.ai_scan_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_scan_runs FROM anon, authenticated;

-- ── 4. Per-app settings ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_scan_settings (
  project_id  uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  -- { rules: { <ruleId>: { enabled, reason } }, accepted: [{ key, reason, at }] }
  overrides   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(overrides::text) <= 131072),
  -- { pins: { "<server>:<tool>": "<sha256 of name, description and schema>" }, approvedAt, approvedBy }
  mcp_pins    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(mcp_pins::text) <= 131072),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

COMMENT ON TABLE public.ai_scan_settings IS
  'ADR 0101: an app''s AI and agents scan choices, set by a person in the console (audited). Overrides never close a finding. mcp_pins are the approved MCP tool hashes; a listed tool whose hash differs is a finding.';

ALTER TABLE public.ai_scan_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_scan_settings FROM anon, authenticated;
