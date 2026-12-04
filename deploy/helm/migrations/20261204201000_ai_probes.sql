-- =============================================================================
-- ADR 0107: endpoint probes, on the Security page.
--
-- An app opts in to send Mushi's fixed prompt-injection probes to its own
-- model endpoint. Mushi sends nothing until the app proves it owns the
-- endpoint's host (a verified SSO domain, the connected Supabase project's
-- functions host, a DNS TXT record or a file) and a person agrees in the
-- console. Reproduced probes become `ai_scan` reports (no new source).
--
--   1. ai_probe_targets: one endpoint per app, how to call it, the ownership
--      token and proof, the optional marker planted in the system prompt,
--      and who agreed when.
--   2. ai_probe_runs: each run's summary (outcome per probe, a fixed reason
--      and a short excerpt with keys removed; never a whole reply). `sent`
--      counts against 30 probes an hour; one running run per app.
--
-- Service role only: the console and MCP reach them through the API, which
-- checks project membership. Idempotent.
-- =============================================================================

-- ── 1. Targets ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_probe_targets (
  project_id       uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  endpoint_url     text NOT NULL CHECK (char_length(endpoint_url) BETWEEN 9 AND 500 AND endpoint_url LIKE 'https://%'),
  host             text NOT NULL CHECK (host ~ '^[a-z0-9.-]{1,253}$'),
  body_template    text NOT NULL CHECK (char_length(body_template) <= 4000 AND position('{{prompt}}' IN body_template) > 0),
  response_path    text CHECK (response_path IS NULL OR char_length(response_path) <= 200),
  auth_mode        text NOT NULL DEFAULT 'none' CHECK (auth_mode IN ('none', 'test_login')),
  marker           text CHECK (marker IS NULL OR marker ~ '^mushi-marker-[a-z0-9]{10}$'),
  token            text NOT NULL CHECK (token ~ '^[0-9a-f]{48}$'),
  proof            text CHECK (proof IS NULL OR proof IN ('sso_domain', 'supabase_project', 'dns', 'file')),
  verified_at      timestamptz,
  last_checked_at  timestamptz,
  last_check_error text CHECK (last_check_error IS NULL OR char_length(last_check_error) <= 400),
  consent_by       uuid,
  consent_at       timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_probe_targets_proof_pair CHECK ((proof IS NULL) = (verified_at IS NULL))
);

COMMENT ON TABLE public.ai_probe_targets IS
  'ADR 0107: the model endpoint an app lets Mushi probe. Nothing is sent until proof is set (re-checked at every run) and a person agreed (consent_at). No secrets: a signed-in endpoint uses the app''s saved test login.';

ALTER TABLE public.ai_probe_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_probe_targets FROM anon, authenticated;

-- ── 2. Runs ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_probe_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  trigger      text NOT NULL CHECK (trigger IN ('manual', 'mcp', 'fix_merged')),
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'refused', 'error')),
  sent         integer NOT NULL DEFAULT 0 CHECK (sent BETWEEN 0 AND 100),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(summary::text) <= 131072),
  error        text CHECK (error IS NULL OR char_length(error) <= 400)
);

CREATE INDEX IF NOT EXISTS ai_probe_runs_project_started_idx
  ON public.ai_probe_runs (project_id, started_at DESC);

-- One running run per app: a second start fails on this index instead of racing the hourly cap.
CREATE UNIQUE INDEX IF NOT EXISTS ai_probe_runs_one_running
  ON public.ai_probe_runs (project_id)
  WHERE status = 'running';

COMMENT ON TABLE public.ai_probe_runs IS
  'ADR 0107: one run of the endpoint probes. summary: outcome per probe with a fixed reason and a short excerpt (keys removed), what did not run and why. sent counts against 30 probes an hour per app.';

ALTER TABLE public.ai_probe_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_probe_runs FROM anon, authenticated;
