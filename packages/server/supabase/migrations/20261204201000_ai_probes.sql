-- =============================================================================
-- ADR 0107: endpoint probes, on the Security page.
--
-- An app opts in to send Mushi's fixed prompt-injection probes to its own
-- model endpoint. Mushi sends nothing until the app proves it owns the
-- endpoint's host (a verified SSO domain, the connected Supabase project's
-- functions host, a DNS TXT record or a file) and a person agrees in the
-- console. Reproduced probes become `ai_scan` reports (no new source).
--
--   1. ai_probe_targets: one endpoint per app, how to call it (extra header
--      values in Vault), the ownership token and proof, the optional marker
--      planted in the system prompt, who agreed when, and a daily limit with
--      the probes still waiting for the next day.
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
  body_template    text NOT NULL CHECK (char_length(body_template) <= 16000 AND position('{{prompt}}' IN body_template) > 0),
  response_path    text CHECK (response_path IS NULL OR char_length(response_path) <= 200),
  auth_mode        text NOT NULL DEFAULT 'none' CHECK (auth_mode IN ('none', 'test_login', 'anon_guest')),
  marker           text CHECK (marker IS NULL OR marker ~ '^mushi-marker-[a-z0-9]{10}$'),
  token            text NOT NULL CHECK (token ~ '^[0-9a-f]{48}$'),
  proof            text CHECK (proof IS NULL OR proof IN ('sso_domain', 'supabase_project', 'dns', 'file')),
  verified_at      timestamptz,
  last_checked_at  timestamptz,
  last_check_error text CHECK (last_check_error IS NULL OR char_length(last_check_error) <= 400),
  consent_by       uuid,
  consent_at       timestamptz,
  -- Extra headers (an allowlisted Origin, a device id): names here, values in
  -- one Vault secret. A credential header (Authorization, Cookie, ...) is kept
  -- only when a person marked it as one.
  header_names       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(header_names) <= 8),
  credential_headers text[] NOT NULL DEFAULT '{}' CHECK (credential_headers <@ header_names),
  headers_ref        text CHECK (headers_ref IS NULL OR headers_ref LIKE 'vault://%'),
  -- The endpoint's own messages-a-day limit: a run sends only what today
  -- allows; the rest waits in `round` and goes after resume_after.
  daily_limit      integer CHECK (daily_limit IS NULL OR daily_limit BETWEEN 1 AND 100),
  round            jsonb CHECK (round IS NULL OR (jsonb_typeof(round) = 'object' AND octet_length(round::text) <= 65536)),
  resume_after     timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_probe_targets_proof_pair CHECK ((proof IS NULL) = (verified_at IS NULL)),
  CONSTRAINT ai_probe_targets_headers_pair CHECK ((headers_ref IS NULL) = (cardinality(header_names) = 0)),
  CONSTRAINT ai_probe_targets_resume_pair CHECK (resume_after IS NULL OR round IS NOT NULL)
);

-- The daily security check resumes waiting rounds.
CREATE INDEX IF NOT EXISTS ai_probe_targets_resume_idx
  ON public.ai_probe_targets (resume_after)
  WHERE resume_after IS NOT NULL;

COMMENT ON TABLE public.ai_probe_targets IS
  'ADR 0107: the model endpoint an app lets Mushi probe. Nothing is sent until proof is set (re-checked at every run) and a person agreed (consent_at). A signed-in endpoint uses the app''s saved test login; extra header values live in Vault (headers_ref), names only here. round/resume_after: probes waiting for the endpoint''s next day.';

ALTER TABLE public.ai_probe_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_probe_targets FROM anon, authenticated;

-- ── 2. Runs ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ai_probe_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  trigger      text NOT NULL CHECK (trigger IN ('manual', 'mcp', 'fix_merged', 'resume')),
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
