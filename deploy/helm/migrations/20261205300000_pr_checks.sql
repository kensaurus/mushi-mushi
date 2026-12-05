-- =============================================================================
-- 20261205300000_pr_checks
--
-- ADR 0116: "Mushi check" on every pull request of a connected repo, not only
-- on Mushi's own fixes. One row per pull request head: what Mushi checked
-- (screens before and after, design rules, easy to understand, destructive
-- actions), the outcome (pass / hold / not_checked), the GitHub check run it
-- posted, and an owner's override with its reason.
--
--   pr_checks                      one row per (app, repo, PR, head)
--   project_settings.pr_check_mode off (default) / warn / block, audited
--   project_settings.screens_floor a page falling below it holds (0 = none):
--                                  0 for apps that exist now, 6 for new apps
--   uq_ux_runs_open_branch_capture_pr  one open branch capture per PR head
--                                  (a capture's subject is a fix or a PR now)
--
-- Verify:
--   select column_name from information_schema.columns where table_name = 'pr_checks';                 -- 23 rows
--   select column_name from information_schema.columns where table_name = 'project_settings'
--     and column_name in ('pr_check_mode', 'screens_floor');                                            -- 2 rows
--   select count(*) from project_settings where screens_floor <> 0;  -- 0 right after the apply
--   select indexname from pg_indexes where indexname = 'uq_ux_runs_open_branch_capture_pr';             -- 1 row
--   select polname from pg_policy where polrelid = 'public.pr_checks'::regclass;                        -- 2 rows
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.pr_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  repo             text NOT NULL CHECK (repo ~ '^[a-z0-9._-]{1,100}/[a-z0-9._-]{1,100}$'),
  pr_number        integer NOT NULL CHECK (pr_number > 0),
  head_sha         text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_ref         text CHECK (base_ref IS NULL OR char_length(base_ref) <= 200),
  title            text CHECK (title IS NULL OR char_length(title) <= 300),
  author           text CHECK (author IS NULL OR char_length(author) <= 100),
  -- The head lives in a fork: its screens are never captured on the app's worker (untrusted code).
  from_fork        boolean NOT NULL DEFAULT false,
  -- running: reading the change; waiting: screens are being captured; done: outcome final for this head.
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting', 'done')),
  outcome          text NOT NULL DEFAULT 'not_checked' CHECK (outcome IN ('pass', 'hold', 'not_checked')),
  checks           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) <= 10),
  reasons          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array' AND jsonb_array_length(reasons) <= 30),
  ui_touched       boolean NOT NULL DEFAULT false,
  screens_run_id   uuid REFERENCES public.ux_runs(id) ON DELETE SET NULL,
  check_run_id     bigint,
  -- Why the check could not be posted on GitHub (the App lacks Checks: write there); null when it was.
  post_error       text CHECK (post_error IS NULL OR char_length(post_error) <= 500),
  override_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  override_reason  text CHECK (override_reason IS NULL OR char_length(override_reason) BETWEEN 3 AND 500),
  overridden_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  CONSTRAINT pr_checks_one_per_head UNIQUE (project_id, repo, pr_number, head_sha),
  -- override_by goes NULL when the person's account is deleted; the reason and time stay.
  CONSTRAINT pr_checks_override_pair CHECK ((override_reason IS NULL) = (overridden_at IS NULL))
);

COMMENT ON TABLE public.pr_checks IS
  'ADR 0116: "Mushi check" on one pull request head of a connected repo (any PR, not only Mushi fixes): screens before/after, design rules, easy to understand, destructive actions; outcome pass / hold / not_checked, the GitHub check run, and an owner override with its reason. Members read; the service role writes.';

CREATE INDEX IF NOT EXISTS pr_checks_project_recent ON public.pr_checks (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pr_checks_waiting ON public.pr_checks (status, updated_at) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS pr_checks_pr ON public.pr_checks (project_id, repo, pr_number, created_at DESC);

ALTER TABLE public.pr_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pr_checks_member_select ON public.pr_checks;
CREATE POLICY pr_checks_member_select ON public.pr_checks
  FOR SELECT TO authenticated USING ((SELECT private.is_project_member(project_id)));
DROP POLICY IF EXISTS pr_checks_service_write ON public.pr_checks;
CREATE POLICY pr_checks_service_write ON public.pr_checks
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE public.pr_checks FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.pr_checks FROM authenticated;
GRANT SELECT ON TABLE public.pr_checks TO authenticated;

ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS pr_check_mode text NOT NULL DEFAULT 'off'
    CHECK (pr_check_mode IN ('off', 'warn', 'block')),
  ADD COLUMN IF NOT EXISTS screens_floor smallint NOT NULL DEFAULT 0
    CHECK (screens_floor BETWEEN 0 AND 9);

-- Upgrade (public OSS rule, 2026-12-05): apps that exist now keep their old
-- behaviour, no floor (the ADD COLUMN above fills them with 0). Apps created
-- from now on get the floor 6. An owner changes it under Fixes > Mushi check.
ALTER TABLE public.project_settings ALTER COLUMN screens_floor SET DEFAULT 6;

COMMENT ON COLUMN public.project_settings.pr_check_mode IS
  'ADR 0116: "Mushi check" on every pull request of this app''s repos. off (default): none; warn: posted, a hold reads neutral; block: hold = failure, not checked = action_required. Every change audited with a reason.';
COMMENT ON COLUMN public.project_settings.screens_floor IS
  'ADR 0116: a changed page whose score falls below this (from at or above it, by more than 1 point, on two judgments) holds the change. 0 = no floor.';

-- A branch capture's subject is a fix (fix_attempt_id) or a pull request check (pr_check_id): one open capture per PR head.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_runs_open_branch_capture_pr
  ON public.ux_runs (project_id, (current_progress ->> 'pr_check_id'), (current_progress ->> 'head_sha'))
  WHERE kind = 'scorecard' AND status IN ('queued', 'running') AND (current_progress ->> 'kind') = 'branch_capture'
    AND (current_progress ->> 'pr_check_id') IS NOT NULL;
CREATE INDEX IF NOT EXISTS ux_runs_branch_capture_pr
  ON public.ux_runs (project_id, (current_progress ->> 'pr_check_id'))
  WHERE kind = 'scorecard' AND (current_progress ->> 'kind') = 'branch_capture' AND (current_progress ->> 'pr_check_id') IS NOT NULL;
