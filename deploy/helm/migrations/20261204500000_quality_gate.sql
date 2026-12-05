-- ADR 0102: Quality gate and rollback for AI-made fixes and releases.
--
-- 1. Attribution: a work claim records the model and coding agent its lane
--    ran at claim time, and the fix it produced copies the model into
--    fix_attempts.llm_model (NULL for every local-worker fix before this).
-- 2. fix_quality_checks: one verdict (ship / hold / needs_you) per fix PR
--    head, with the checks behind it (model policy, design rules, screen
--    scores, first-time user test) and an optional person's approval.
-- 3. Per-app policy on project_settings: the gate's mode (off / warn /
--    block, default block; every change audited with a reason), which models may
--    ship screen changes without a person, the score drop that holds a fix,
--    whether screen scores are required, extra banned patterns, and an
--    optional deploy workflow "Roll back this release" may run.
-- 4. fix_regressions.signal gains 'person_asked': "Revert this fix" from the
--    console opens the same revert PR the regression path opens.
-- 5. release_rollbacks: what "Roll back this release" did, step by step. An
--    open row (lifted_at NULL) freezes the repo: no fix merges and no release
--    train opens there until the revert PR merges or an owner/admin lifts it.

-- ── 1. Attribution ──────────────────────────────────────────────────────────
ALTER TABLE public.work_claims
  ADD COLUMN IF NOT EXISTS model text CHECK (model IS NULL OR char_length(model) <= 120),
  ADD COLUMN IF NOT EXISTS agent text CHECK (agent IS NULL OR char_length(agent) <= 40);

COMMENT ON COLUMN public.work_claims.model IS
  'The model the lane ran when the claim was taken (ADR 0102). Lanes change model; this is the model that did the work.';
COMMENT ON COLUMN public.work_claims.agent IS
  'The coding agent the lane ran when the claim was taken (cursor, claude, ...; ADR 0080, 0102).';

-- ── 2. fix_quality_checks ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.fix_quality_checks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fix_attempt_id uuid NOT NULL REFERENCES public.fix_attempts(id) ON DELETE CASCADE,
  project_id     uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  head_sha       text NOT NULL CHECK (char_length(head_sha) BETWEEN 7 AND 64),
  verdict        text NOT NULL CHECK (verdict IN ('ship', 'hold', 'needs_you')),
  reasons        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array' AND jsonb_array_length(reasons) <= 20),
  checks         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array' AND jsonb_array_length(checks) <= 10),
  ui_touched     boolean NOT NULL DEFAULT false,
  model          text CHECK (model IS NULL OR char_length(model) <= 120),
  agent          text CHECK (agent IS NULL OR char_length(agent) <= 40),
  approved_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at    timestamptz,
  evaluated_at   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fix_quality_checks_one_per_head UNIQUE (fix_attempt_id, head_sha),
  -- approved_by goes NULL when the person's account is deleted; the approval time stays.
  CONSTRAINT fix_quality_checks_approval_pair CHECK (approved_by IS NULL OR approved_at IS NOT NULL)
);

COMMENT ON TABLE public.fix_quality_checks IS
  'ADR 0102: the quality verdict of one fix PR head (ship / hold / needs_you) and the checks behind it: model policy, design rules, screen scores, first-time user test. "Decide for me" queues only a ship (or a head a person approved). Members read; the service role writes.';

CREATE INDEX IF NOT EXISTS fix_quality_checks_project_recent
  ON public.fix_quality_checks (project_id, evaluated_at DESC);

ALTER TABLE public.fix_quality_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fix_quality_checks_member_select ON public.fix_quality_checks;
CREATE POLICY fix_quality_checks_member_select ON public.fix_quality_checks
  FOR SELECT TO authenticated USING ((SELECT private.is_project_member(project_id)));
DROP POLICY IF EXISTS fix_quality_checks_service_write ON public.fix_quality_checks;
CREATE POLICY fix_quality_checks_service_write ON public.fix_quality_checks
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE public.fix_quality_checks FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.fix_quality_checks FROM authenticated;
GRANT SELECT ON TABLE public.fix_quality_checks TO authenticated;

-- ── 3. Per-app policy ───────────────────────────────────────────────────────
ALTER TABLE public.project_settings
  ADD COLUMN IF NOT EXISTS quality_gate_mode text NOT NULL DEFAULT 'block'
    CHECK (quality_gate_mode IN ('off', 'warn', 'block')),
  ADD COLUMN IF NOT EXISTS quality_ui_models text[] NOT NULL
    DEFAULT ARRAY['claude-opus-*', 'claude-fable-*', 'grok-4.7-*', 'gpt-6*']::text[]
    CHECK (cardinality(quality_ui_models) <= 20),
  ADD COLUMN IF NOT EXISTS quality_score_drop smallint NOT NULL DEFAULT 2
    CHECK (quality_score_drop BETWEEN 1 AND 10),
  ADD COLUMN IF NOT EXISTS quality_require_screens boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS quality_banned_patterns text[] NOT NULL DEFAULT '{}'::text[]
    CHECK (cardinality(quality_banned_patterns) <= 30),
  ADD COLUMN IF NOT EXISTS rollback_workflow text
    CHECK (rollback_workflow IS NULL OR rollback_workflow ~ '^\.github/workflows/[A-Za-z0-9._-]{1,80}\.ya?ml$');

COMMENT ON COLUMN public.project_settings.quality_gate_mode IS
  'ADR 0102: off = the gate does not run; warn = it shows its verdict but stops nothing; block = only a ship (or a head a person approved) merges without a person. Holds: screen score drop, broken design rule, stalled first-time user test, vague PR title, AI review hold. Needs a person: high-risk paths, a screen change from a model not trusted for that or one that lost trust on its record, a screen change nothing checked.';
COMMENT ON COLUMN public.project_settings.quality_ui_models IS
  'ADR 0102: models (glob, * = any text) that may ship screen or copy changes without a person. Any other model''s screen change waits for a person.';
COMMENT ON COLUMN public.project_settings.quality_score_drop IS
  'ADR 0102: a screen whose 0-10 score falls by this many points or more holds the fix.';
COMMENT ON COLUMN public.project_settings.rollback_workflow IS
  'ADR 0102: optional deploy workflow (.github/workflows/<file>.yml with a workflow_dispatch trigger). "Roll back this release" runs it on a branch at the commit before the release.';

-- ── 4. "Revert this fix" from the console ───────────────────────────────────
ALTER TABLE public.fix_regressions DROP CONSTRAINT IF EXISTS fix_regressions_signal_check;
ALTER TABLE public.fix_regressions
  ADD CONSTRAINT fix_regressions_signal_check
  CHECK (signal IN ('ci_failed_on_merge', 'report_reopened', 'new_report_in_changed_file', 'person_asked'));

-- ── 5. release_rollbacks ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.release_rollbacks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  train_id        uuid REFERENCES public.release_trains(id) ON DELETE SET NULL,
  repo            text NOT NULL CHECK (char_length(repo) <= 200),
  merge_sha       text NOT NULL CHECK (char_length(merge_sha) BETWEEN 7 AND 64),
  state           text NOT NULL CHECK (state IN ('done', 'partial', 'failed')),
  steps           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) <= 10),
  revert_pr_url   text,
  deploy_run_url  text,
  requested_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lifted_at       timestamptz,
  lifted_by       uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lift_reason     text CHECK (lift_reason IS NULL OR char_length(lift_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- lifted_by goes NULL when the account is deleted, or the revert merging lifted it.
  CONSTRAINT release_rollbacks_lift_pair CHECK (lifted_by IS NULL OR lifted_at IS NOT NULL)
);

COMMENT ON TABLE public.release_rollbacks IS
  'ADR 0102: each "Roll back this release": the revert PR of the release merge and, when the app set a deploy workflow, the redeploy of the commit before it. A row with lifted_at NULL freezes merges and release trains on its repo until the revert PR merges or an owner/admin lifts it. Members read; the service role writes.';

CREATE INDEX IF NOT EXISTS release_rollbacks_project_recent
  ON public.release_rollbacks (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS release_rollbacks_open_freeze
  ON public.release_rollbacks (project_id, created_at DESC) WHERE lifted_at IS NULL;
CREATE INDEX IF NOT EXISTS release_rollbacks_train
  ON public.release_rollbacks (train_id) WHERE train_id IS NOT NULL;

ALTER TABLE public.release_rollbacks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS release_rollbacks_member_select ON public.release_rollbacks;
CREATE POLICY release_rollbacks_member_select ON public.release_rollbacks
  FOR SELECT TO authenticated USING ((SELECT private.is_project_member(project_id)));
DROP POLICY IF EXISTS release_rollbacks_service_write ON public.release_rollbacks;
CREATE POLICY release_rollbacks_service_write ON public.release_rollbacks
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE public.release_rollbacks FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.release_rollbacks FROM authenticated;
GRANT SELECT ON TABLE public.release_rollbacks TO authenticated;
