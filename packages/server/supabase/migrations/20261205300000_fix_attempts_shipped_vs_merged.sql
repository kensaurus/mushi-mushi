-- =============================================================================
-- fix_attempts: "shipped" (what the customer got) apart from "merged" (the
-- attempt's own pull request)
--
-- REGRESSION (2026-12-05): a fix PR closed without merging whose change
-- shipped inside a batch PR was recorded as merged (merged_at, pr_state
-- 'merged'), e.g. glot.it #1695 closed, read as merged via #1698. 282
-- attempts in 8 apps. That fed the model-quality records, per-model trust,
-- the quality gate's track record and the per-attempt regression watch with
-- merges that never happened.
--
-- From here:
--   merged_at       the attempt's OWN pull request merged (unchanged meaning,
--                   now only that).
--   shipped_at      the attempt's change reached the default branch: its own
--                   merge, or a batch PR that carried it (merged_via_pr_*).
--                   What the customer got: report state, Live, metering.
--   shipped_as_is   it shipped inside a batch with its diff unchanged (the
--                   batch carried its head commit). Engineering readers count
--                   such an attempt as merged.
--
-- Correction: every attempt marked merged only through another PR
-- (merged_via_pr_number set and not its own PR) gets merged_at null and
-- pr_state 'closed' (its own PR was closed), keeping shipped_at and
-- merged_via_pr_*. Counts before and after are in the run log of the release.
--
-- Verify after apply:
--   select count(*) from fix_attempts where merged_via_pr_number is not null
--      and merged_via_pr_number is distinct from pr_number and merged_at is not null;  -- 0
--   select count(*) from fix_attempts where merged_at is not null and shipped_at is null; -- 0
--   select tgname from pg_trigger where tgname = 'trg_fix_attempts_shipped_from_merge';     -- 1 row
-- =============================================================================

ALTER TABLE public.fix_attempts
  ADD COLUMN IF NOT EXISTS shipped_at timestamptz,
  ADD COLUMN IF NOT EXISTS shipped_as_is boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.fix_attempts.merged_at IS
  'When the attempt''s OWN pull request merged. A change that shipped inside another PR sets shipped_at, never this.';
COMMENT ON COLUMN public.fix_attempts.shipped_at IS
  'When the attempt''s change reached the default branch: its own merge (= merged_at) or a batch PR (merged_via_pr_*).';
COMMENT ON COLUMN public.fix_attempts.shipped_as_is IS
  'Shipped inside a batch PR with its diff unchanged (the batch carried its head commit): counts as merged for model records.';

-- 0. Whoever records an own merge (a webhook, ci-sync, the merge queue, the verifier) records
--    the ship with it, so no writer has to remember shipped_at.
CREATE OR REPLACE FUNCTION public.fix_attempts_shipped_from_merge()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.merged_at IS NOT NULL AND NEW.shipped_at IS NULL THEN
    NEW.shipped_at := NEW.merged_at;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.fix_attempts_shipped_from_merge() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_fix_attempts_shipped_from_merge ON public.fix_attempts;
CREATE TRIGGER trg_fix_attempts_shipped_from_merge
  BEFORE INSERT OR UPDATE OF merged_at ON public.fix_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.fix_attempts_shipped_from_merge();

-- 1. Every merged attempt has shipped.
UPDATE public.fix_attempts SET shipped_at = merged_at
 WHERE merged_at IS NOT NULL AND shipped_at IS NULL;

-- 2. Attempts merged only through another PR: shipped, not merged. As-is when
--    the release-ship evidence was the head commit itself.
UPDATE public.fix_attempts fa SET
  shipped_as_is = EXISTS (
    SELECT 1 FROM public.fix_events e
     WHERE e.fix_attempt_id = fa.id
       AND e.dedupe_key = 'release_ship:' || fa.id::text
       AND e.payload ->> 'evidence' = 'commit'
  ),
  merged_at = NULL,
  pr_state = 'closed'
 WHERE fa.merged_via_pr_number IS NOT NULL
   AND fa.merged_via_pr_number IS DISTINCT FROM fa.pr_number
   AND fa.merged_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS fix_attempts_shipped_idx
  ON public.fix_attempts (project_id, shipped_at)
  WHERE shipped_at IS NOT NULL;

-- 3. Combined fixes (ADR 0111): children take the lead's shipped state too.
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
    NEW.shipped_at := l.shipped_at;
    NEW.shipped_as_is := l.shipped_as_is;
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
    shipped_at = NEW.shipped_at,
    shipped_as_is = NEW.shipped_as_is,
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
         c.check_run_conclusion, c.check_run_updated_at, c.ci_infra, c.merged_at, c.shipped_at, c.shipped_as_is,
         c.merged_via_pr_number, c.merged_via_pr_url, c.regressed_at, c.live_at, c.live_commit, c.live_source,
         c.live_checked_at, c.llm_model, c.repo_id)
      IS DISTINCT FROM
        (NEW.status, NEW.branch, NEW.pr_url, NEW.pr_number, NEW.pr_state, NEW.commit_sha, NEW.merge_commit_sha,
         NEW.files_changed, NEW.lines_changed, NEW.summary, NEW.review_passed, NEW.review_reasoning, NEW.error,
         NEW.failure_category, NEW.failure_diagnostic, NEW.started_at, NEW.completed_at, NEW.check_run_status,
         NEW.check_run_conclusion, NEW.check_run_updated_at, NEW.ci_infra, NEW.merged_at, NEW.shipped_at, NEW.shipped_as_is,
         NEW.merged_via_pr_number, NEW.merged_via_pr_url, NEW.regressed_at, NEW.live_at, NEW.live_commit, NEW.live_source,
         NEW.live_checked_at, NEW.llm_model, NEW.repo_id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.fix_attempts_combined_pull() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fix_attempts_combined_push() FROM PUBLIC, anon, authenticated;

-- 4. Readers in SQL.
--    Customer-facing counts read shipped: a fix that reached the app is a fix merged for the customer.
CREATE OR REPLACE FUNCTION public.console_project_counts(p_project_ids uuid[])
 RETURNS TABLE(project_id uuid, report_count bigint, fix_count bigint, merged_fix_count bigint, indexed_file_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select p.pid,
         (select count(*)
            from public.reports r
           where r.project_id = p.pid
             and coalesce(r.custom_metadata ->> 'source', '') <> 'mushi_sample'),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid and f.shipped_at is not null),
         (select count(*)
            from public.project_codebase_files cf
           where cf.project_id = p.pid
             and cf.symbol_name is null
             and cf.tombstoned_at is null)
    from unnest(p_project_ids) as p(pid);
$function$;

--    Follow-ups never run on a fix that already shipped, through its own PR or a batch.
CREATE OR REPLACE FUNCTION public.local_followup_inputs(p_project_id uuid, p_agents text[], p_since timestamp with time zone, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with a as (
    select fa.id, fa.project_id, fa.report_id, fa.agent, fa.pr_url, fa.pr_number, fa.pr_state,
           fa.merged_at, fa.repo_id, fa.commit_sha, fa.ci_infra, fa.created_at
    from public.fix_attempts fa
    where fa.project_id = p_project_id
      and fa.agent = any(p_agents)
      and fa.pr_url is not null
      and fa.merged_at is null
      and fa.shipped_at is null
      and fa.created_at >= p_since
    order by fa.created_at desc
    limit p_limit
  ),
  live as (
    select a.id from a
    where a.pr_state is distinct from 'merged' and a.pr_state is distinct from 'closed'
  )
  select jsonb_build_object(
    'attempts', coalesce((select jsonb_agg(to_jsonb(a) - 'created_at' order by a.created_at desc) from a), '[]'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', r.fix_attempt_id, 'status', r.status, 'verdict', r.verdict, 'head_sha', r.head_sha, 'findings', r.findings))
      from public.fix_reviews r
      where r.fix_attempt_id in (select id from live)
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', e.fix_attempt_id, 'kind', e.kind, 'dedupe_key', e.dedupe_key))
      from public.fix_events e
      where e.fix_attempt_id in (select id from live)
        and (e.dedupe_key like 'local-followup:%' or e.dedupe_key like 'local-followup-skip:%' or e.dedupe_key like 'local-ci-repair-request:%')
    ), '[]'::jsonb),
    'cloud_rounds', coalesce((
      select jsonb_agg(jsonb_build_object('fix_attempt_id', f.fix_attempt_id, 'head_sha_before', f.head_sha_before))
      from public.fix_review_followups f
      where f.fix_attempt_id in (select id from live) and f.cursor_agent_id is not null
    ), '[]'::jsonb)
  )
$function$;

--    The public scoreboard counts fixes that reached the apps (shipped), as a customer sees them.
CREATE OR REPLACE FUNCTION public.public_scoreboard(p_days integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH window_start AS (
    SELECT now() - make_interval(days => greatest(1, least(coalesce(p_days, 60), 365))) AS t
  ),
  own AS (
    SELECT p.id
      FROM public.projects p
      JOIN public.organizations o ON o.id = p.organization_id
     WHERE o.billing_mode = 'complimentary'
       AND p.name !~* 'demo'
  ),
  window_reports AS (
    SELECT r.id,
           r.reporter_token_hash,
           (r.source = 'widget'
             AND coalesce(r.environment->>'userAgent', '') !~* '(mushi-|headless|playwright|puppeteer|console sweep)'
             AND coalesce(r.custom_metadata->>'source', '') !~* '(audit|sweep|import|fresh|admin_test_report|admin_file|captureexception)'
           ) AS from_user
      FROM public.reports r
     WHERE r.project_id IN (SELECT id FROM own)
       AND r.created_at >= (SELECT t FROM window_start)
  ),
  merged AS (
    SELECT fa.report_id, fa.shipped_at AS merged_at
      FROM public.fix_attempts fa
     WHERE fa.project_id IN (SELECT id FROM own)
       AND fa.shipped_at >= (SELECT t FROM window_start)
  ),
  first_merge AS (
    SELECT DISTINCT ON (m.report_id) m.merged_at, rep.created_at AS reported_at
      FROM merged m
      JOIN public.reports rep ON rep.id = m.report_id
     ORDER BY m.report_id, m.merged_at
  ),
  reviews AS (
    SELECT fr.verdict
      FROM public.fix_reviews fr
     WHERE fr.project_id IN (SELECT id FROM own)
       AND fr.status = 'completed'
       AND fr.completed_at >= (SELECT t FROM window_start)
  ),
  weeks AS (
    SELECT generate_series(
      date_trunc('week', (SELECT t FROM window_start)),
      date_trunc('week', now()),
      interval '1 week'
    ) AS week_start
  )
  SELECT jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 60), 365)),
    'apps', (SELECT count(*) FROM own),
    'user_reports', (SELECT count(*) FROM window_reports WHERE from_user),
    'reporters', (SELECT count(DISTINCT reporter_token_hash) FROM window_reports WHERE from_user),
    'other_reports', (SELECT count(*) FROM window_reports WHERE NOT from_user),
    'fixes_merged', (SELECT count(*) FROM merged),
    'merged_from_users', (SELECT count(*) FROM merged m JOIN window_reports w ON w.id = m.report_id WHERE w.from_user),
    'reviews', (SELECT count(*) FROM reviews),
    'reviews_hold', (SELECT count(*) FROM reviews WHERE verdict = 'hold'),
    'median_hours_to_merged_fix', (
      SELECT round((percentile_cont(0.5) WITHIN GROUP (
        ORDER BY extract(epoch FROM fm.merged_at - fm.reported_at) / 3600.0
      ))::numeric, 1)
        FROM first_merge fm
    ),
    'weekly_merged', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'week_start', to_char(w.week_start, 'YYYY-MM-DD'),
        'merged', (SELECT count(*) FROM merged m
                    WHERE m.merged_at >= w.week_start AND m.merged_at < w.week_start + interval '1 week')
      ) ORDER BY w.week_start), '[]'::jsonb)
        FROM weeks w
    )
  );
$function$;

--    Agent behaviour is an engineering record: only the attempt's own merge, or a batch that carried it unchanged.
--    Regressions too: the 72 h watch also watches a fix shipped in a batch at the batch's merge commit (ADR 0116,
--    safety follows what shipped), but a regression counts against the attempt only when its own diff shipped.
CREATE OR REPLACE FUNCTION public.rollup_agent_behaviour(p_day date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_from timestamptz := p_day::timestamp at time zone 'utc';
  v_to timestamptz := (p_day + 1)::timestamp at time zone 'utc';
  v_n integer;
begin
  with
  rv as (
    select project_id, count(*) n, count(*) filter (where verdict = 'merge') m, count(*) filter (where verdict = 'hold') h
      from public.fix_reviews where status = 'completed' and completed_at >= v_from and completed_at < v_to group by 1),
  mg as (select project_id, count(*) n from public.fix_attempts
          where coalesce(merged_at, case when shipped_as_is then shipped_at end) >= v_from
            and coalesce(merged_at, case when shipped_as_is then shipped_at end) < v_to group by 1),
  rg as (select r.project_id, count(distinct r.fix_attempt_id) n from public.fix_regressions r
          join public.fix_attempts a on a.id = r.fix_attempt_id
          where r.created_at >= v_from and r.created_at < v_to and (a.merged_at is not null or a.shipped_as_is)
          group by 1),
  runs as (
    select project_id, lane_id, claimed_at, outcome in ('failed', 'timeout', 'lease_expired') bad
      from public.work_claims
     where finished_at is not null and claimed_at >= v_from and claimed_at < v_to
       and coalesce(kind, 'fix') not in ('capture', 'fresh_eyes')
       and coalesce(outcome, '') not in ('skipped', 'gone', 'stopped', '')
    union all
    select project_id, null::uuid, created_at, status = 'failed'
      from public.fix_dispatch_jobs
     where created_at >= v_from and created_at < v_to and status in ('failed', 'completed', 'completed_no_pr')),
  grp as (
    select project_id, lane_id, bad,
           sum(case when bad then 0 else 1 end) over (partition by project_id, lane_id order by claimed_at) g
      from runs),
  streaks as (
    select project_id, max(n) longest from (
      select project_id, lane_id, g, count(*) filter (where bad) n from grp group by 1, 2, 3) s group by 1),
  fr as (select project_id, count(*) n, count(*) filter (where bad) f from runs group by 1),
  cost as (
    select project_id, sum(cost_usd) usd from public.llm_invocations
     where created_at >= v_from and created_at < v_to and cost_usd is not null
       and function_name = any (public.agent_fix_cost_functions())
     group by 1),
  ids as (
    select project_id from rv union select project_id from mg union select project_id from rg
    union select project_id from fr union select project_id from cost)
  insert into public.agent_behaviour_daily as d
    (project_id, day, reviews, reviews_merge, reviews_hold, merged, reverted, fix_runs, fix_runs_failed, longest_failure_streak, fix_cost_usd, computed_at)
  select i.project_id, p_day, coalesce(rv.n, 0), coalesce(rv.m, 0), coalesce(rv.h, 0), coalesce(mg.n, 0), coalesce(rg.n, 0),
         coalesce(fr.n, 0), coalesce(fr.f, 0), coalesce(streaks.longest, 0), coalesce(cost.usd, 0), now()
    from ids i
    join public.projects p on p.id = i.project_id
    left join rv on rv.project_id = i.project_id
    left join mg on mg.project_id = i.project_id
    left join rg on rg.project_id = i.project_id
    left join fr on fr.project_id = i.project_id
    left join streaks on streaks.project_id = i.project_id
    left join cost on cost.project_id = i.project_id
  on conflict (project_id, day) do update set
    reviews = excluded.reviews, reviews_merge = excluded.reviews_merge, reviews_hold = excluded.reviews_hold,
    merged = excluded.merged, reverted = excluded.reverted, fix_runs = excluded.fix_runs,
    fix_runs_failed = excluded.fix_runs_failed, longest_failure_streak = excluded.longest_failure_streak,
    fix_cost_usd = excluded.fix_cost_usd, computed_at = excluded.computed_at;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
