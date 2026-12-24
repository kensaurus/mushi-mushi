-- 20261225100000_ci_costs_default_branch
--
-- The CI cost pages counted only main and master as the main branch. A repo
-- whose default branch has another name (trunk, develop, ...) saw its
-- main-branch runs as ordinary branch runs. Both functions now also know
-- project_repos.default_branch of the same repo: ci_cost_facts calls its runs
-- 'default', ci_runner_comparison gives their minutes in the new key
-- default_billed_minutes (a workflow may keep main on GitHub, but not develop).
--
-- Same bodies as 20261022050303 and 20261027091500 apart from that. work_mem is
-- repeated from 20261111093351: CREATE OR REPLACE would drop it.
-- TypeScript twins: aggregateCostFacts and aggregateCiJobs.
-- Idempotent. Rollback: run the two older definitions and 20261111093351 again.

CREATE OR REPLACE FUNCTION public.ci_runner_comparison(project_ids uuid[], p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET work_mem = '64MB'
AS $fn$
WITH d AS (
  -- Each repo's own default branch, as "owner/name" in lower case.
  SELECT DISTINCT r.project_id, r.default_branch AS branch,
    substring(regexp_replace(lower(btrim(r.repo_url)), '(\.git)?/?([#?].*)?$', '') FROM 'github\.com[/:]([^/\s]+/[^/\s#?]+)$') AS repo
  FROM public.project_repos r
  WHERE r.project_id = ANY (project_ids) AND r.default_branch IS NOT NULL
),
j AS (
  SELECT
    c.project_id,
    c.repo,
    COALESCE(c.workflow_name, '(unnamed workflow)') AS workflow_name,
    c.job_name,
    c.event,
    c.head_branch,
    c.pr_number,
    GREATEST(COALESCE(c.run_attempt, 1), 1) AS run_attempt,
    c.status,
    c.ci_kind,
    c.runner_name,
    COALESCE(c.runner_labels, '{}'::text[]) AS runner_labels,
    c.queue_seconds,
    c.duration_seconds,
    c.started_at,
    c.completed_at,
    c.gh_created_at,
    CASE
      WHEN c.runner_kind IN ('self_hosted', 'github_hosted') THEN c.runner_kind
      WHEN EXISTS (SELECT 1 FROM unnest(c.runner_labels) l WHERE lower(btrim(l)) = 'self-hosted') THEN 'self_hosted'
      WHEN c.runner_name ~* '^GitHub Actions [0-9]+$' THEN 'github_hosted'
      WHEN NULLIF(btrim(c.runner_group_name), '') IS NOT NULL THEN
        CASE WHEN lower(btrim(c.runner_group_name)) = 'github actions' THEN 'github_hosted' ELSE 'self_hosted' END
      WHEN cardinality(c.runner_labels) > 0
       AND NOT EXISTS (SELECT 1 FROM unnest(c.runner_labels) l WHERE btrim(l) !~* '^(ubuntu|windows|macos)-[A-Za-z0-9_.-]+$') THEN 'github_hosted'
      ELSE 'unknown'
    END AS cls,
    CASE
      WHEN EXISTS (SELECT 1 FROM unnest(COALESCE(c.runner_labels, '{}'::text[]) || COALESCE(c.runner_name, '')) n
                    WHERE lower(n) LIKE 'macos%' OR lower(n) LIKE '%-macos%') THEN 'macos'
      WHEN EXISTS (SELECT 1 FROM unnest(COALESCE(c.runner_labels, '{}'::text[]) || COALESCE(c.runner_name, '')) n
                    WHERE lower(n) LIKE 'windows%' OR lower(n) LIKE '%-windows%') THEN 'windows'
      ELSE 'linux'
    END AS os,
    (d.branch IS NOT NULL AND lower(d.branch) NOT IN ('main', 'master')) AS on_own_default
  FROM public.ci_jobs c
  LEFT JOIN d ON d.project_id = c.project_id AND d.repo = lower(c.repo) AND d.branch = c.head_branch
  WHERE c.project_id = ANY (project_ids)
    AND c.gh_created_at >= p_from
    AND c.gh_created_at <= p_to
),
k AS (
  SELECT
    j.*,
    CASE WHEN j.cls = 'self_hosted' AND j.runner_name IS NOT NULL
      THEN regexp_replace(j.runner_name, '^(.+?)-[0-9]{8,13}(-[a-z0-9]{1,6})?$', '\1', 'i')
    END AS base,
    (j.status = 'completed' AND j.started_at IS NOT NULL AND j.duration_seconds IS NOT NULL) AS ran,
    CASE WHEN j.status = 'completed' AND j.started_at IS NOT NULL AND j.duration_seconds IS NOT NULL AND j.duration_seconds >= 0
      THEN GREATEST(1, ceil(j.duration_seconds / 60.0))::integer
      ELSE 0
    END AS billed,
    (j.event IN ('pull_request', 'pull_request_target') OR j.pr_number IS NOT NULL) AS is_pr
  FROM j
),
g AS (
  SELECT
    project_id, repo, cls, os, base,
    count(*) AS jobs,
    count(*) FILTER (WHERE ci_kind = 'queue_expired') AS expired,
    count(*) FILTER (WHERE status = 'completed' AND ci_kind <> 'skipped') AS finished,
    count(*) FILTER (WHERE status = 'completed' AND ci_kind IN ('runner_lost', 'queue_expired', 'waiting_for_runner')) AS infra,
    count(*) FILTER (WHERE is_pr AND ci_kind IN ('passed', 'code_failure', 'runner_lost', 'queue_expired')) AS pr_counted,
    count(*) FILTER (WHERE is_pr AND ci_kind = 'passed') AS pr_passed,
    percentile_disc(0.5) WITHIN GROUP (ORDER BY queue_seconds) FILTER (WHERE started_at IS NOT NULL AND queue_seconds IS NOT NULL) AS queue_p50,
    percentile_disc(0.95) WITHIN GROUP (ORDER BY queue_seconds) FILTER (WHERE started_at IS NOT NULL AND queue_seconds IS NOT NULL) AS queue_p95,
    percentile_disc(0.5) WITHIN GROUP (ORDER BY duration_seconds) FILTER (WHERE ran) AS run_p50,
    percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_seconds) FILTER (WHERE ran) AS run_p95,
    COALESCE(sum(duration_seconds) FILTER (WHERE ran), 0) AS raw_seconds,
    COALESCE(sum(billed), 0) AS billed_minutes,
    count(*) FILTER (WHERE ran AND run_attempt > 1) AS rerun_jobs,
    COALESCE(sum(billed) FILTER (WHERE ran AND run_attempt > 1), 0) AS rerun_billed_minutes,
    count(*) FILTER (WHERE ran AND duration_seconds < 20) AS tiny_jobs,
    COALESCE(sum(duration_seconds) FILTER (WHERE ran AND duration_seconds < 20), 0) AS tiny_raw_seconds
  FROM k
  GROUP BY project_id, repo, cls, os, base
),
gl AS (
  SELECT k.project_id, k.repo, k.cls, k.os, k.base, array_agg(DISTINCT l ORDER BY l) AS labels
  FROM k CROSS JOIN LATERAL unnest(k.runner_labels[1:10]) AS l
  GROUP BY k.project_id, k.repo, k.cls, k.os, k.base
),
p AS (
  SELECT project_id, repo, workflow_name, job_name, cls,
    count(*) AS passed,
    percentile_disc(0.5) WITHIN GROUP (ORDER BY duration_seconds) AS run_p50
  FROM k
  WHERE ran AND ci_kind = 'passed'
  GROUP BY project_id, repo, workflow_name, job_name, cls
),
w AS (
  SELECT project_id, repo, workflow_name, job_name, cls, os, base,
    count(*) AS jobs,
    COALESCE(sum(billed), 0) AS billed_minutes,
    COALESCE(sum(duration_seconds), 0) AS raw_seconds,
    COALESCE(sum(billed) FILTER (WHERE lower(head_branch) IN ('main', 'master')), 0) AS main_billed_minutes,
    COALESCE(sum(billed) FILTER (WHERE on_own_default), 0) AS default_billed_minutes,
    COALESCE(sum(billed) FILTER (WHERE head_branch LIKE 'dependabot/%'), 0) AS dependabot_billed_minutes
  FROM k
  WHERE ran
  GROUP BY project_id, repo, workflow_name, job_name, cls, os, base
),
wl AS (
  SELECT k.project_id, k.repo, k.workflow_name, k.job_name, k.cls, k.os, k.base, array_agg(DISTINCT l ORDER BY l) AS labels
  FROM k CROSS JOIN LATERAL unnest(k.runner_labels[1:10]) AS l
  WHERE k.ran
  GROUP BY k.project_id, k.repo, k.workflow_name, k.job_name, k.cls, k.os, k.base
),
iv AS (
  SELECT base, started_at AS s, completed_at AS e
  FROM k
  WHERE cls = 'self_hosted' AND base IS NOT NULL AND ran AND completed_at > started_at
),
ivo AS (
  SELECT base, s, e,
    max(e) OVER (PARTITION BY base ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end
  FROM iv
),
ivg AS (
  SELECT base, s, e,
    sum(CASE WHEN prev_end IS NULL OR s > prev_end THEN 1 ELSE 0 END) OVER (PARTITION BY base ORDER BY s, e) AS island
  FROM ivo
),
merged AS (
  SELECT base, min(s) AS s, max(e) AS e
  FROM ivg
  GROUP BY base, island
)
SELECT jsonb_build_object(
  'groups', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', g.project_id, 'repo', g.repo, 'runner_class', g.cls, 'os', g.os, 'runner_base', g.base,
      'labels', COALESCE(to_jsonb(gl.labels), '[]'::jsonb),
      'jobs', g.jobs, 'expired', g.expired, 'finished', g.finished, 'infra', g.infra,
      'pr_counted', g.pr_counted, 'pr_passed', g.pr_passed,
      'queue_p50', g.queue_p50, 'queue_p95', g.queue_p95, 'run_p50', g.run_p50, 'run_p95', g.run_p95,
      'raw_seconds', g.raw_seconds, 'billed_minutes', g.billed_minutes,
      'rerun_jobs', g.rerun_jobs, 'rerun_billed_minutes', g.rerun_billed_minutes,
      'tiny_jobs', g.tiny_jobs, 'tiny_raw_seconds', g.tiny_raw_seconds))
    FROM g
    LEFT JOIN gl
      ON gl.project_id = g.project_id AND gl.repo = g.repo AND gl.cls = g.cls AND gl.os = g.os
     AND gl.base IS NOT DISTINCT FROM g.base
  ), '[]'::jsonb),
  'pairs', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', p.project_id, 'repo', p.repo, 'workflow_name', p.workflow_name, 'job_name', p.job_name,
      'runner_class', p.cls, 'passed', p.passed, 'run_p50', p.run_p50))
    FROM p
  ), '[]'::jsonb),
  'workflows', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', w.project_id, 'repo', w.repo, 'workflow_name', w.workflow_name, 'job_name', w.job_name,
      'runner_class', w.cls, 'os', w.os, 'runner_base', w.base,
      'labels', COALESCE(to_jsonb(wl.labels), '[]'::jsonb),
      'jobs', w.jobs, 'billed_minutes', w.billed_minutes, 'raw_seconds', w.raw_seconds,
      'main_billed_minutes', w.main_billed_minutes, 'default_billed_minutes', w.default_billed_minutes, 'dependabot_billed_minutes', w.dependabot_billed_minutes))
    FROM w
    LEFT JOIN wl
      ON wl.project_id = w.project_id AND wl.repo = w.repo AND wl.workflow_name = w.workflow_name
     AND wl.job_name = w.job_name AND wl.cls = w.cls AND wl.os = w.os AND wl.base IS NOT DISTINCT FROM w.base
  ), '[]'::jsonb),
  'intervals', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('runner_base', m.base, 'start', m.s, 'end', m.e))
    FROM (SELECT base, s, e FROM merged ORDER BY s DESC LIMIT 5000) m
  ), '[]'::jsonb),
  'oldest', (SELECT min(gh_created_at) FROM j),
  'jobs', (SELECT count(*) FROM j)
);
$fn$;

CREATE OR REPLACE FUNCTION public.ci_cost_facts(project_ids uuid[], p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET work_mem = '64MB'
AS $fn$
WITH d AS (
  -- Each repo's own default branch, as "owner/name" in lower case.
  SELECT DISTINCT r.project_id, r.default_branch AS branch,
    substring(regexp_replace(lower(btrim(r.repo_url)), '(\.git)?/?([#?].*)?$', '') FROM 'github\.com[/:]([^/\s]+/[^/\s#?]+)$') AS repo
  FROM public.project_repos r
  WHERE r.project_id = ANY (project_ids) AND r.default_branch IS NOT NULL
),
j AS (
  SELECT
    c.project_id,
    c.repo,
    COALESCE(c.workflow_name, '(unnamed workflow)') AS workflow_name,
    c.job_name,
    COALESCE(c.event, '') AS event,
    c.pr_number,
    c.run_id,
    c.steps,
    CASE
      WHEN lower(c.head_branch) IN ('main', 'master') OR d.branch IS NOT NULL THEN 'default'
      WHEN c.head_branch ~ '^[^/]+/MUSHI-.*-local-cursor$'
        OR c.head_branch LIKE 'cursor/mushi-fix-%'
        OR c.head_branch LIKE 'mushi/%' THEN 'agent'
      ELSE 'other'
    END AS branch_kind,
    CASE
      WHEN c.runner_kind IN ('self_hosted', 'github_hosted') THEN c.runner_kind
      WHEN EXISTS (SELECT 1 FROM unnest(c.runner_labels) l WHERE lower(btrim(l)) = 'self-hosted') THEN 'self_hosted'
      WHEN c.runner_name ~* '^GitHub Actions [0-9]+$' THEN 'github_hosted'
      WHEN NULLIF(btrim(c.runner_group_name), '') IS NOT NULL THEN
        CASE WHEN lower(btrim(c.runner_group_name)) = 'github actions' THEN 'github_hosted' ELSE 'self_hosted' END
      WHEN cardinality(c.runner_labels) > 0
       AND NOT EXISTS (SELECT 1 FROM unnest(c.runner_labels) l WHERE btrim(l) !~* '^(ubuntu|windows|macos)-[A-Za-z0-9_.-]+$') THEN 'github_hosted'
      ELSE 'unknown'
    END AS cls,
    CASE
      WHEN EXISTS (SELECT 1 FROM unnest(COALESCE(c.runner_labels, '{}'::text[]) || COALESCE(c.runner_name, '')) n
                    WHERE lower(n) LIKE 'macos%' OR lower(n) LIKE '%-macos%') THEN 'macos'
      WHEN EXISTS (SELECT 1 FROM unnest(COALESCE(c.runner_labels, '{}'::text[]) || COALESCE(c.runner_name, '')) n
                    WHERE lower(n) LIKE 'windows%' OR lower(n) LIKE '%-windows%') THEN 'windows'
      ELSE 'linux'
    END AS os,
    CASE WHEN c.status = 'completed' AND c.started_at IS NOT NULL AND c.duration_seconds IS NOT NULL AND c.duration_seconds >= 0
      THEN GREATEST(1, ceil(c.duration_seconds / 60.0))::integer
      ELSE 0
    END AS billed
  FROM public.ci_jobs c
  LEFT JOIN d ON d.project_id = c.project_id AND d.repo = lower(c.repo) AND d.branch = c.head_branch
  WHERE c.project_id = ANY (project_ids)
    AND c.gh_created_at >= p_from
    AND c.gh_created_at <= p_to
),
e AS (
  SELECT project_id, repo, workflow_name, job_name, event, branch_kind, cls, os,
    count(*) AS jobs,
    count(DISTINCT run_id) AS runs,
    COALESCE(sum(billed), 0) AS billed_minutes
  FROM j
  GROUP BY project_id, repo, workflow_name, job_name, event, branch_kind, cls, os
),
p AS (
  SELECT project_id, repo, pr_number, workflow_name, cls, os,
    count(*) AS jobs,
    COALESCE(sum(billed), 0) AS billed_minutes
  FROM j
  WHERE pr_number IS NOT NULL AND billed > 0
  GROUP BY project_id, repo, pr_number, workflow_name, cls, os
),
s AS (
  SELECT j.project_id, j.repo, j.workflow_name, j.job_name, j.os, st->>'name' AS step_name,
    count(*) AS runs,
    sum((st->>'seconds')::numeric) AS seconds
  FROM j
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(j.steps) = 'array' THEN j.steps ELSE '[]'::jsonb END) AS st
  WHERE j.cls = 'github_hosted'
    AND jsonb_typeof(st) = 'object'
    AND COALESCE(st->>'name', '') <> ''
    AND COALESCE(st->>'seconds', '') ~ '^[0-9]+(\.[0-9]+)?$'
  GROUP BY j.project_id, j.repo, j.workflow_name, j.job_name, j.os, st->>'name'
)
SELECT jsonb_build_object(
  'events', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', e.project_id, 'repo', e.repo, 'workflow_name', e.workflow_name, 'job_name', e.job_name,
      'event', e.event, 'branch_kind', e.branch_kind, 'runner_class', e.cls, 'os', e.os,
      'jobs', e.jobs, 'runs', e.runs, 'billed_minutes', e.billed_minutes))
    FROM e
  ), '[]'::jsonb),
  'prs', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', p.project_id, 'repo', p.repo, 'pr_number', p.pr_number, 'workflow_name', p.workflow_name,
      'runner_class', p.cls, 'os', p.os, 'jobs', p.jobs, 'billed_minutes', p.billed_minutes))
    FROM p
  ), '[]'::jsonb),
  'steps', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'project_id', s.project_id, 'repo', s.repo, 'workflow_name', s.workflow_name, 'job_name', s.job_name,
      'os', s.os, 'step_name', s.step_name, 'runs', s.runs, 'seconds', s.seconds))
    FROM s
  ), '[]'::jsonb),
  'jobs', (SELECT count(*) FROM j)
);
$fn$;

REVOKE ALL ON FUNCTION public.ci_runner_comparison(uuid[], timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ci_runner_comparison(uuid[], timestamptz, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.ci_cost_facts(uuid[], timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ci_cost_facts(uuid[], timestamptz, timestamptz) TO service_role;
