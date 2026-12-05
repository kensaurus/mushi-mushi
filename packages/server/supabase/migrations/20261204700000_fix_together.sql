-- =============================================================================
-- 20261204700000_fix_together
--
-- "Fix selected together" (ADR 0111): a person ticks several findings (Bugs,
-- Security) and gets ONE pull request that fixes them all.
--
-- One fix attempt per report stays the rule, so every per-report reader
-- (the report page, bug_state, fix-report-truth, the Fixes queue, the fixing
-- and release sweeps) keeps working:
--
--   fix_attempts.combined_into   NULL on the lead attempt (the one that owns
--                                the pull request); on every other selected
--                                report's attempt it points at the lead.
--
-- A child attempt MIRRORS its lead's run and pull-request state (status,
-- branch, pr_url, pr_number, pr_state, CI, merged_at, ...). The trigger below
-- copies it on insert and after every write to the lead, whoever wrote it
-- (fix-worker, a cloud agent's webhook, ci-sync, the merge queue). Effects that
-- belong to a report (its status, the reporter's notice, plugin events) fan
-- out in code (_shared/fix-together.ts), from finalizeFixMerge and
-- finalizeFixClosedUnmerged.
--
-- The lead alone owns the pull request's identity: uq_fix_attempts_pr_url now
-- covers lead rows only (children carry the same pr_url), and every lookup by
-- pull request, branch or commit reads lead rows only. A child whose report
-- was closed meanwhile is set 'cancelled' and no longer mirrored.
--
-- The local worker (ADR 0048) takes a combined fix as one claim:
--   work_queue.combined_report_ids  the other reports queued with this one
--   work_claims.combined_into       a child claim per other report, so
--                                   uq_work_claims_active_report keeps every
--                                   lane and cloud dispatch off them
--
-- ADDITIVE: nullable columns, a new unique index built before the old one is
-- dropped (identical while no child exists), triggers that do nothing for a
-- row without children. Apply before the code that reads combined_into.
--
-- Verify after apply:
--   select column_name from information_schema.columns where table_schema = 'public'
--      and ((table_name = 'fix_attempts' and column_name = 'combined_into')
--        or (table_name = 'work_claims' and column_name = 'combined_into')
--        or (table_name = 'work_queue' and column_name = 'combined_report_ids'));      -- 3 rows
--   select indexdef from pg_indexes where indexname = 'uq_fix_attempts_pr_url';       -- ... AND combined_into IS NULL
--   select tgname from pg_trigger where tgrelid = 'public.fix_attempts'::regclass
--      and tgname like 'trg_fix_attempts_combined%';                                 -- 2 rows
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check'; -- has fix_together
-- =============================================================================

ALTER TABLE public.fix_attempts
  ADD COLUMN IF NOT EXISTS combined_into uuid REFERENCES public.fix_attempts (id) ON DELETE SET NULL;

ALTER TABLE public.fix_attempts DROP CONSTRAINT IF EXISTS fix_attempts_combined_not_self;
ALTER TABLE public.fix_attempts
  ADD CONSTRAINT fix_attempts_combined_not_self CHECK (combined_into IS NULL OR combined_into <> id);

COMMENT ON COLUMN public.fix_attempts.combined_into IS
  'Fix selected together (ADR 0111): the lead attempt that owns the pull request fixing this report with others. NULL on a lead and on every single-report fix. A child mirrors its lead''s run and PR state (trg_fix_attempts_combined_push).';

CREATE INDEX IF NOT EXISTS idx_fix_attempts_combined_into
  ON public.fix_attempts (combined_into) WHERE combined_into IS NOT NULL;

-- One attempt per pull request, counting leads only: a child carries its lead's pr_url.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fix_attempts_pr_url_lead
  ON public.fix_attempts (pr_url) WHERE pr_url IS NOT NULL AND combined_into IS NULL;
DROP INDEX IF EXISTS public.uq_fix_attempts_pr_url;
ALTER INDEX public.uq_fix_attempts_pr_url_lead RENAME TO uq_fix_attempts_pr_url;

-- A child takes its lead's state when it is made (or attached), and a child's
-- lead is a lead of the same app, for another report.
CREATE OR REPLACE FUNCTION public.fix_attempts_combined_pull()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  l public.fix_attempts%ROWTYPE;
BEGIN
  IF NEW.combined_into IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO l FROM public.fix_attempts WHERE id = NEW.combined_into;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'combined_into % is not a fix attempt', NEW.combined_into USING ERRCODE = '23503';
  END IF;
  IF l.combined_into IS NOT NULL THEN
    RAISE EXCEPTION 'combined_into must name a lead attempt, not another child' USING ERRCODE = '23514';
  END IF;
  IF l.project_id IS DISTINCT FROM NEW.project_id OR l.report_id IS NOT DISTINCT FROM NEW.report_id THEN
    RAISE EXCEPTION 'a combined fix joins reports of one app, one attempt per report' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM 'cancelled' THEN
    NEW.status := l.status;
    NEW.agent := l.agent;
    NEW.branch := l.branch;
    NEW.pr_url := l.pr_url;
    NEW.pr_number := l.pr_number;
    NEW.pr_state := l.pr_state;
    NEW.commit_sha := l.commit_sha;
    NEW.merge_commit_sha := l.merge_commit_sha;
    NEW.files_changed := l.files_changed;
    NEW.lines_changed := l.lines_changed;
    NEW.summary := l.summary;
    NEW.review_passed := l.review_passed;
    NEW.review_reasoning := l.review_reasoning;
    NEW.error := l.error;
    NEW.failure_category := l.failure_category;
    NEW.failure_diagnostic := l.failure_diagnostic;
    NEW.started_at := l.started_at;
    NEW.completed_at := l.completed_at;
    NEW.check_run_status := l.check_run_status;
    NEW.check_run_conclusion := l.check_run_conclusion;
    NEW.check_run_updated_at := l.check_run_updated_at;
    NEW.ci_infra := l.ci_infra;
    NEW.merged_at := l.merged_at;
    NEW.merged_via_pr_number := l.merged_via_pr_number;
    NEW.merged_via_pr_url := l.merged_via_pr_url;
    NEW.regressed_at := l.regressed_at;
    NEW.live_at := l.live_at;
    NEW.live_commit := l.live_commit;
    NEW.live_source := l.live_source;
    NEW.live_checked_at := l.live_checked_at;
    NEW.llm_model := l.llm_model;
    NEW.repo_id := l.repo_id;
  END IF;
  RETURN NEW;
END;
$$;

-- After every write to a lead: its children take the same state. Cancelled
-- children (their report was closed meanwhile) keep theirs.
CREATE OR REPLACE FUNCTION public.fix_attempts_combined_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.fix_attempts c SET
    status = NEW.status,
    branch = NEW.branch,
    pr_url = NEW.pr_url,
    pr_number = NEW.pr_number,
    pr_state = NEW.pr_state,
    commit_sha = NEW.commit_sha,
    merge_commit_sha = NEW.merge_commit_sha,
    files_changed = NEW.files_changed,
    lines_changed = NEW.lines_changed,
    summary = NEW.summary,
    review_passed = NEW.review_passed,
    review_reasoning = NEW.review_reasoning,
    error = NEW.error,
    failure_category = NEW.failure_category,
    failure_diagnostic = NEW.failure_diagnostic,
    started_at = NEW.started_at,
    completed_at = NEW.completed_at,
    check_run_status = NEW.check_run_status,
    check_run_conclusion = NEW.check_run_conclusion,
    check_run_updated_at = NEW.check_run_updated_at,
    ci_infra = NEW.ci_infra,
    merged_at = NEW.merged_at,
    merged_via_pr_number = NEW.merged_via_pr_number,
    merged_via_pr_url = NEW.merged_via_pr_url,
    regressed_at = NEW.regressed_at,
    live_at = NEW.live_at,
    live_commit = NEW.live_commit,
    live_source = NEW.live_source,
    live_checked_at = NEW.live_checked_at,
    llm_model = NEW.llm_model,
    repo_id = NEW.repo_id
  WHERE c.combined_into = NEW.id
    AND c.status IS DISTINCT FROM 'cancelled'
    AND (c.status, c.branch, c.pr_url, c.pr_number, c.pr_state, c.commit_sha, c.merge_commit_sha,
         c.files_changed, c.lines_changed, c.summary, c.review_passed, c.review_reasoning, c.error,
         c.failure_category, c.failure_diagnostic, c.started_at, c.completed_at, c.check_run_status,
         c.check_run_conclusion, c.check_run_updated_at, c.ci_infra, c.merged_at, c.merged_via_pr_number,
         c.merged_via_pr_url, c.regressed_at, c.live_at, c.live_commit, c.live_source, c.live_checked_at,
         c.llm_model, c.repo_id)
      IS DISTINCT FROM
        (NEW.status, NEW.branch, NEW.pr_url, NEW.pr_number, NEW.pr_state, NEW.commit_sha, NEW.merge_commit_sha,
         NEW.files_changed, NEW.lines_changed, NEW.summary, NEW.review_passed, NEW.review_reasoning, NEW.error,
         NEW.failure_category, NEW.failure_diagnostic, NEW.started_at, NEW.completed_at, NEW.check_run_status,
         NEW.check_run_conclusion, NEW.check_run_updated_at, NEW.ci_infra, NEW.merged_at, NEW.merged_via_pr_number,
         NEW.merged_via_pr_url, NEW.regressed_at, NEW.live_at, NEW.live_commit, NEW.live_source, NEW.live_checked_at,
         NEW.llm_model, NEW.repo_id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.fix_attempts_combined_pull() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fix_attempts_combined_push() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_fix_attempts_combined_pull ON public.fix_attempts;
CREATE TRIGGER trg_fix_attempts_combined_pull
  BEFORE INSERT OR UPDATE OF combined_into ON public.fix_attempts
  FOR EACH ROW
  WHEN (NEW.combined_into IS NOT NULL)
  EXECUTE FUNCTION public.fix_attempts_combined_pull();

DROP TRIGGER IF EXISTS trg_fix_attempts_combined_push ON public.fix_attempts;
CREATE TRIGGER trg_fix_attempts_combined_push
  AFTER INSERT OR UPDATE ON public.fix_attempts
  FOR EACH ROW
  WHEN (NEW.combined_into IS NULL)
  EXECUTE FUNCTION public.fix_attempts_combined_push();

-- The local worker: a queued combined fix, and the claims that hold its reports.
ALTER TABLE public.work_queue
  ADD COLUMN IF NOT EXISTS combined_report_ids uuid[];
COMMENT ON COLUMN public.work_queue.combined_report_ids IS
  'Fix selected together (ADR 0111): the other reports this queued report is fixed with, in one pull request. Only a daemon whose host takes fix_together claims it.';

ALTER TABLE public.work_claims
  ADD COLUMN IF NOT EXISTS combined_into uuid REFERENCES public.work_claims (id) ON DELETE SET NULL;
COMMENT ON COLUMN public.work_claims.combined_into IS
  'Fix selected together (ADR 0111): the lead claim of a combined fix. A child claim holds its report (uq_work_claims_active_report) and is renewed and ended with the lead.';
CREATE INDEX IF NOT EXISTS idx_work_claims_combined_into
  ON public.work_claims (combined_into) WHERE combined_into IS NOT NULL;

-- A daemon says it takes combined fixes (the CLI that builds one prompt and
-- one PR body for several reports); an older daemon is never offered one.
ALTER TABLE public.work_hosts DROP CONSTRAINT IF EXISTS work_hosts_takes_check;
ALTER TABLE public.work_hosts
  ADD CONSTRAINT work_hosts_takes_check
    CHECK (takes <@ ARRAY['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together']::text[]);
