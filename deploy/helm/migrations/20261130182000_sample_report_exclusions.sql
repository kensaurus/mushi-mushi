-- ============================================================================
-- 20261130182000_sample_report_exclusions.sql
--
-- Every new project now starts with one labelled sample bug (ADR 0075 §10,
-- functions/_shared/sample-report.ts): a `reports` row with
-- custom_metadata.source = 'mushi_sample', reports.source = 'api', status
-- 'classified' and a written diagnosis. It is inserted directly (no
-- usage_events row, so the quota never counts it) and must not count as a
-- report anywhere a person reads a number. Forward-only: no existing project
-- gets one, and no row is written here.
--
-- This migration only re-declares three read functions (additive, same
-- signatures, same grants):
--   1. is_activation_candidate_report(): 'mushi_sample' joins the fixture
--      list, the SQL twin of NOT_FIRST_REPORT_SOURCES (first-report.ts).
--      funnel-real-report-parity.test.ts compares the two lists.
--   2. console_project_counts(): report_count leaves the sample out, so a new
--      project still reads "no reports yet" (setup checklist, first-report
--      card, /projects).
--   3. dashboard_chart_rollup(): the dashboard charts leave it out.
-- Bodies are the live definitions (pg_get_functiondef, 2026-11-30) plus the
-- one filter each.
--
-- Verify after apply:
--   select public.is_activation_candidate_report('widget', '{"source":"mushi_sample"}'::jsonb, 'https://example.com/a'); -- f
--   select public.is_activation_candidate_report('widget', '{}'::jsonb, 'https://example.com/a');                         -- t
--   select * from public.console_project_counts(array[]::uuid[]);                                                         -- 0 rows
-- ============================================================================

-- ── 1. is_activation_candidate_report() ─────────────────────────────────────
create or replace function public.is_activation_candidate_report(
  p_source          text,
  p_custom_metadata jsonb,
  p_url             text
)
returns boolean
language sql
immutable
set search_path = public
as $act$
  select coalesce(p_source, 'widget') in ('widget', 'sdk')
     and coalesce(p_custom_metadata ->> 'source', '') not in (
           'admin_test_report', 'mushi-marketing-seed', 'mushi_sample', 'admin_file', 'cli_wizard')
     and coalesce(p_url, '') !~* '^cli://'
     and coalesce(p_url, '') !~* '^[a-z][a-z0-9+.-]*://((localhost|127\.[0-9.]+|0\.0\.0\.0|\[::1\]):[0-9]+|(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9.]+(:[0-9]+)?|[a-z0-9.-]+\.(localhost|local|test)(:[0-9]+)?)([/?#]|$)';
$act$;

comment on function public.is_activation_candidate_report(text, jsonb, text) is
  'True when a report is a real end-user report from a deployed app: SQL twin of isActivationCandidate in functions/_shared/activation.ts (end-user source, not a NOT_FIRST_REPORT_SOURCES fixture or the new-project sample, not a cli:// tool URL, not a LOCAL_DEV_URL_PATTERN dev URL). funnel-real-report-parity.test.ts compares the two. Service role only.';

revoke all on function public.is_activation_candidate_report(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.is_activation_candidate_report(text, jsonb, text) to service_role;

-- ── 2. console_project_counts() ─────────────────────────────────────────────
create or replace function public.console_project_counts(p_project_ids uuid[])
returns table(project_id uuid, report_count bigint, fix_count bigint, merged_fix_count bigint, indexed_file_count bigint)
language sql
stable
set search_path = public
as $function$
  select p.pid,
         (select count(*)
            from public.reports r
           where r.project_id = p.pid
             and coalesce(r.custom_metadata ->> 'source', '') <> 'mushi_sample'),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid and f.merged_at is not null),
         (select count(*)
            from public.project_codebase_files cf
           where cf.project_id = p.pid
             and cf.symbol_name is null
             and cf.tombstoned_at is null)
    from unnest(p_project_ids) as p(pid);
$function$;

-- ── 3. dashboard_chart_rollup() ─────────────────────────────────────────────
create or replace function public.dashboard_chart_rollup(p_project_ids uuid[], p_since timestamp with time zone)
returns jsonb
language sql
stable
set search_path = public
as $function$
  select jsonb_build_object(
    'report_days', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.day)
        from (
          select (r.created_at at time zone 'UTC')::date as day,
                 count(*) as total,
                 count(*) filter (where lower(coalesce(r.severity, '')) = 'critical') as critical,
                 count(*) filter (where lower(coalesce(r.severity, '')) = 'high') as high,
                 count(*) filter (where lower(coalesce(r.severity, '')) = 'medium') as medium,
                 count(*) filter (where lower(coalesce(r.severity, '')) = 'low') as low,
                 count(*) filter (
                   where lower(coalesce(r.severity, '')) not in ('critical', 'high', 'medium', 'low')
                 ) as unscored
            from public.reports r
           where r.project_id = any(p_project_ids)
             and r.created_at >= p_since
             and coalesce(r.custom_metadata ->> 'source', '') <> 'mushi_sample'
           group by 1
        ) d
    ), '[]'::jsonb),
    'llm_days', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.day)
        from (
          select (l.created_at at time zone 'UTC')::date as day,
                 count(*) as calls,
                 coalesce(sum(coalesce(l.input_tokens, 0)::bigint + coalesce(l.output_tokens, 0)), 0) as tokens,
                 coalesce(sum(coalesce(l.latency_ms, 0)::bigint), 0) as latency_ms,
                 count(*) filter (where l.status is distinct from 'success') as failures
            from public.llm_invocations l
           where l.project_id = any(p_project_ids)
             and l.created_at >= p_since
           group by 1
        ) d
    ), '[]'::jsonb),
    'components', coalesce((
      select jsonb_agg(jsonb_build_object('component', c.component, 'count', c.n) order by c.n desc, c.newest desc)
        from (
          select btrim(r.component, E' \t\r\n') as component,
                 count(*) as n,
                 max(r.created_at) as newest
            from public.reports r
           where r.project_id = any(p_project_ids)
             and r.created_at >= p_since
             and btrim(coalesce(r.component, ''), E' \t\r\n') <> ''
             and coalesce(r.custom_metadata ->> 'source', '') <> 'mushi_sample'
           group by 1
           order by n desc, newest desc
           limit 6
        ) c
    ), '[]'::jsonb)
  );
$function$;
