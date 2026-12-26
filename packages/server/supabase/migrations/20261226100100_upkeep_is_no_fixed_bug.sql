-- =============================================================================
-- 20261226100100_upkeep_is_no_fixed_bug
--
-- An upkeep run (ADR 0161) ends in a pull request with a report and a fix attempt of its own. Merged upkeep is no
-- fixed bug, so the functions behind the numbers a person reads leave both out: a fix by agent = 'upkeep', a report
-- by custom_metadata source = 'upkeep', a worker's claim by kind = 'upkeep'. The functions in TypeScript do the
-- same (_shared/upkeep-link.ts).
--
-- Seven functions, each with the text of its last version and these conditions added. No row, no right and no
-- signature changes, and the numbers of an app without upkeep stay the same.
--
-- Order: none. It reads only columns that were there before, so it can run before or after the functions.
--
-- Way back: none is needed. It may stay when the rest of upkeep is taken back: without rows of upkeep every one of
-- these functions answers what it answered before. The body each one had before stands in:
--   console_project_counts      20261205300100_fix_attempts_shipped_vs_merged.sql
--   dashboard_chart_rollup      20261130182000_sample_report_exclusions.sql
--   public_scoreboard           20261205300100_fix_attempts_shipped_vs_merged.sql
--   fix_outcome_strata_counts   20261214300000_fix_outcome_strata.sql
--   report_dismissal_breakdown  20261202110000_bugs_trail_and_live.sql
--   rollup_agent_behaviour      20261205300100_fix_attempts_shipped_vs_merged.sql
--   safety_evaluate             20261216100000_safety_stop_counts_merges.sql
-- =============================================================================
set local lock_timeout = '5s';

-- The app list and the setup checklist: reports, fixes, merged fixes.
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
             and coalesce(r.custom_metadata ->> 'source', '') not in ('mushi_sample', 'upkeep')),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid and f.agent is distinct from 'upkeep'),
         (select count(*) from public.fix_attempts f where f.project_id = p.pid and f.shipped_at is not null and f.agent is distinct from 'upkeep'),
         (select count(*)
            from public.project_codebase_files cf
           where cf.project_id = p.pid
             and cf.symbol_name is null
             and cf.tombstoned_at is null)
    from unnest(p_project_ids) as p(pid);
$function$;

-- The dashboard's reports per day and per part of the app.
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
             and coalesce(r.custom_metadata ->> 'source', '') not in ('mushi_sample', 'upkeep')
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
             and coalesce(r.custom_metadata ->> 'source', '') not in ('mushi_sample', 'upkeep')
           group by 1
           order by n desc, newest desc
           limit 6
        ) c
    ), '[]'::jsonb)
  );
$function$;

-- The public scoreboard: fixes merged, time to a merged fix, reviews.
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
       AND r.custom_metadata->>'source' IS DISTINCT FROM 'upkeep'
  ),
  merged AS (
    SELECT fa.report_id, fa.shipped_at AS merged_at
      FROM public.fix_attempts fa
     WHERE fa.project_id IN (SELECT id FROM own)
       AND fa.shipped_at >= (SELECT t FROM window_start)
       AND fa.agent IS DISTINCT FROM 'upkeep'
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
       AND NOT EXISTS (SELECT 1 FROM public.fix_attempts fa WHERE fa.id = fr.fix_attempt_id AND fa.agent = 'upkeep')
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

-- How often a fix of this kind works out, shown before a fix starts.
create or replace function public.fix_outcome_strata_counts(p_window_days integer default 60, p_recent_days integer default 28)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with fa as (
    select report_id,
           min(created_at) as first_at,
           bool_or(merged_at is not null or shipped_at is not null) as shipped,
           bool_or((merged_at is not null or shipped_at is not null) and regressed_at is null) as ok,
           bool_or(pr_state in ('open', 'draft') or status in ('pending', 'queued', 'running')) as open_attempt
      from public.fix_attempts
     where agent is distinct from 'upkeep'
     group by report_id
  ),
  r as (
    select r.project_id,
           case
             when r.stage2_model is not null then 'stage2'
             when r.stage1_model = 'heuristic' then 'none'
             when r.stage1_model is not null then 'stage1'
             when coalesce(r.confidence, (r.stage2_analysis->>'confidence')::float) is not null then 'rule'
             else 'none'
           end as method,
           case
             when r.source is null or r.source in ('widget', 'sdk') then 'widget'
             when r.source = 'api' then 'api'
             when r.source = 'sentry' then 'sentry'
             when r.source in ('cloudwatch', 'sdk_health') then 'alarm'
             when r.source in ('site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan',
                               'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard',
                               'native_config', 'security_check', 'ai_scan') then 'check'
             else 'other'
           end as source_kind,
           round(coalesce(r.confidence, (r.stage2_analysis->>'confidence')::float)::numeric, 2) as p_raw,
           fa.first_at >= now() - make_interval(days => p_recent_days) as recent,
           fa.ok
      from public.reports r
      join fa on fa.report_id = r.id
     where fa.first_at >= now() - make_interval(days => p_window_days)
       and not (fa.open_attempt and not fa.shipped)
  ),
  g as (
    select method, source_kind, project_id, p_raw, recent, count(*)::int as n, count(*) filter (where ok)::int as shipped_ok
      from r
     group by method, source_kind, project_id, p_raw, recent
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'method', method, 'source_kind', source_kind, 'project_id', project_id,
           'p_raw', p_raw, 'recent', recent, 'n', n, 'shipped_ok', shipped_ok)), '[]'::jsonb)
    from g;
$$;

-- Why bugs were dismissed: a closed upkeep pull request dismisses no bug.
CREATE OR REPLACE FUNCTION public.report_dismissal_breakdown(p_project_ids uuid[])
RETURNS TABLE (bugs bigint, dismissed bigint, by_person bigint, in_bulk bigint, set_aside bigint, estimated bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public', 'pg_catalog'
AS $$
  WITH b AS (
    SELECT r.project_id, r.status, r.closed_reason, r.closed_via, coalesce(r.closed_at, r.updated_at) AS closed_time
      FROM public.reports r
     WHERE r.project_id = ANY (p_project_ids)
       AND r.lane = 'bug'
       AND (r.custom_metadata->>'source' IS NULL
            OR r.custom_metadata->>'source' NOT IN ('admin_test_report', 'mushi-marketing-seed', 'mushi_sample', 'upkeep'))
  ),
  d AS (
    SELECT b.*,
           count(*) OVER (
             PARTITION BY b.project_id, date_trunc('minute', b.closed_time), (b.closed_reason = 'expired_no_progress')
           ) AS same_minute
      FROM b
     WHERE b.status = 'dismissed'
  ),
  k AS (
    SELECT CASE
             WHEN closed_via = 'expiry' OR closed_reason = 'expired_no_progress' THEN 'set_aside'
             WHEN closed_via IN ('bulk', 'agent', 'automatic') THEN 'bulk'
             WHEN closed_via = 'person' THEN 'person'
             WHEN closed_reason IN ('duplicate', 'deferred_over_cap') THEN 'bulk'
             WHEN same_minute >= 3 THEN 'bulk'
             ELSE 'person'
           END AS kind,
           (closed_via IS NULL AND closed_reason IS DISTINCT FROM 'expired_no_progress') AS guessed
      FROM d
  )
  SELECT (SELECT count(*) FROM b),
         (SELECT count(*) FROM d),
         count(*) FILTER (WHERE kind = 'person'),
         count(*) FILTER (WHERE kind = 'bulk'),
         count(*) FILTER (WHERE kind = 'set_aside'),
         count(*) FILTER (WHERE guessed)
    FROM k;
$$;

-- The daily numbers of the fix agents: reviews, merged, reverted, runs, failures in a row.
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
      from public.fix_reviews r where status = 'completed' and completed_at >= v_from and completed_at < v_to
       and not exists (select 1 from public.fix_attempts a where a.id = r.fix_attempt_id and a.agent = 'upkeep') group by 1),
  mg as (select project_id, count(*) n from public.fix_attempts
          where agent is distinct from 'upkeep'
            and coalesce(merged_at, case when shipped_as_is then shipped_at end) >= v_from
            and coalesce(merged_at, case when shipped_as_is then shipped_at end) < v_to group by 1),
  rg as (select r.project_id, count(distinct r.fix_attempt_id) n from public.fix_regressions r
          join public.fix_attempts a on a.id = r.fix_attempt_id
          where r.created_at >= v_from and r.created_at < v_to and a.agent is distinct from 'upkeep' and (a.merged_at is not null or a.shipped_as_is)
          group by 1),
  runs as (
    select project_id, lane_id, claimed_at, outcome in ('failed', 'timeout', 'lease_expired') bad
      from public.work_claims
     where finished_at is not null and claimed_at >= v_from and claimed_at < v_to
       and coalesce(kind, 'fix') not in ('capture', 'fresh_eyes', 'upkeep')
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

-- A lane that fails upkeep jobs does not stop its fixes: upkeep stops itself after three.
CREATE OR REPLACE FUNCTION public.safety_evaluate(p_project uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS SETOF safety_stops
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_wh integer := 24;
  v_reg_max integer := 5;
  v_mult numeric := 3;
  v_floor numeric := 5;
  v_ceiling numeric := 25;
  v_streak integer := 8;
  v_since timestamptz;
  v_reset timestamptz;
  v_n integer;
  v_spend numeric;
  v_base numeric;
  v_cause text;
  v_msg text;
  v_detail jsonb;
  v_row public.safety_stops;
  v_lane record;
  v_window text;
begin
  select coalesce(ps.safety_window_hours, 24), coalesce(ps.safety_regressions_max, 5),
         coalesce(ps.safety_spend_multiplier, 3), coalesce(ps.safety_spend_floor_usd, 5),
         coalesce(ps.safety_spend_ceiling_usd, 25), coalesce(ps.safety_failure_streak, 8)
    into v_wh, v_reg_max, v_mult, v_floor, v_ceiling, v_streak
    from public.project_settings ps where ps.project_id = p_project;
  -- No settings row: the defaults above.
  v_wh := coalesce(v_wh, 24); v_reg_max := coalesce(v_reg_max, 5); v_mult := coalesce(v_mult, 3);
  v_floor := coalesce(v_floor, 5); v_ceiling := coalesce(v_ceiling, 25); v_streak := coalesce(v_streak, 8);
  v_window := case when v_wh = 24 then 'the last 24 hours' else 'the last ' || v_wh || ' hours' end;

  -- Whole app: regressions, then spend.
  if not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'project' and s.reset_at is null) then
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'project';
    v_since := greatest(p_now - make_interval(hours => v_wh), coalesce(v_reset, '-infinity'::timestamptz));
    v_cause := null;

    -- One merge counts once: a combined PR that shipped five fixes and then broke is one bad merge,
    -- not five (glot.it 2026-12-07: PR #1710 carried five fixes and tripped the stop on its own).
    select count(distinct coalesce(r.merge_sha, r.fix_attempt_id::text)) into v_n
      from public.fix_regressions r
     where r.project_id = p_project and r.created_at > v_since and r.created_at <= p_now;
    if v_n >= v_reg_max then
      v_cause := 'regressions';
      v_msg := v_n || ' merges of fixes broke something in ' || v_window ||
        ' (CI failed after the merge, or the bug came back), so Mushi Mushi paused automatic fixes, merges and local lanes for this app.';
      v_detail := jsonb_build_object('regressions', v_n, 'threshold', v_reg_max, 'window_hours', v_wh, 'since', v_since);
    else
      select coalesce(sum(i.cost_usd), 0) into v_spend
        from public.llm_invocations i
       where i.project_id = p_project and i.cost_usd is not null and i.created_at > v_since and i.created_at <= p_now;
      -- The 7 days before the window, scaled to the window's length. Resets do not move the baseline.
      select coalesce(sum(i.cost_usd), 0) / 7.0 * v_wh / 24.0 into v_base
        from public.llm_invocations i
       where i.project_id = p_project and i.cost_usd is not null
         and i.created_at > p_now - make_interval(hours => v_wh) - interval '7 days'
         and i.created_at <= p_now - make_interval(hours => v_wh);
      if v_spend >= v_ceiling then
        v_cause := 'spend_ceiling';
        v_msg := 'This app spent $' || to_char(v_spend, 'FM999999990.00') || ' on AI in ' || v_window ||
          ', over its $' || to_char(v_ceiling, 'FM999999990.00') || ' safety ceiling, so Mushi paused automatic fixes, merges and local lanes for this app.';
      elsif v_spend >= greatest(v_mult * v_base, v_floor) then
        v_cause := 'spend_spike';
        v_msg := 'This app spent $' || to_char(v_spend, 'FM999999990.00') || ' on AI in ' || v_window ||
          ', more than ' || rtrim(to_char(v_mult, 'FM9990.99'), '.') || ' times its usual $' || to_char(v_base, 'FM999999990.00') ||
          ', so Mushi paused automatic fixes, merges and local lanes for this app.';
      end if;
      if v_cause is not null then
        v_detail := jsonb_build_object('spend_usd', round(v_spend, 4), 'baseline_usd', round(v_base, 4), 'multiplier', v_mult,
          'floor_usd', v_floor, 'ceiling_usd', v_ceiling, 'window_hours', v_wh, 'since', v_since);
      end if;
    end if;

    if v_cause is not null then
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'project', v_cause, v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'project', 'cause', v_cause));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'project', 'cause', v_cause, 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end if;

  -- Cloud fixes: failed fix jobs in a row (7 days, after the last reset).
  if not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'cloud' and s.reset_at is null) then
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'cloud';
    v_since := greatest(p_now - interval '7 days', coalesce(v_reset, '-infinity'::timestamptz));
    select count(*) filter (where j.status = 'failed') into v_n
      from (
        select fj.status from public.fix_dispatch_jobs fj
         where fj.project_id = p_project and fj.status in ('failed', 'completed', 'completed_no_pr')
           and fj.created_at > v_since and fj.created_at <= p_now
         order by fj.created_at desc
         limit v_streak
      ) j;
    if v_n >= v_streak then
      v_msg := 'Cloud fixes failed ' || v_n || ' times in a row, so Mushi paused cloud fixes for this app.';
      v_detail := jsonb_build_object('failures', v_n, 'threshold', v_streak, 'since', v_since);
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'cloud', 'failure_streak', v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'cloud', 'cause', 'failure_streak'));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'cloud', 'cause', 'failure_streak', 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end if;

  -- Local lanes: failed runs in a row per lane. Skipped, gone and stopped runs say nothing about the agent.
  for v_lane in
    select l.id, l.name from public.work_lanes l
     where l.project_id = p_project
       and not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'lane:' || l.id and s.reset_at is null)
  loop
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'lane:' || v_lane.id;
    v_since := greatest(p_now - interval '7 days', coalesce(v_reset, '-infinity'::timestamptz));
    select count(*) filter (where c.outcome in ('failed', 'timeout', 'lease_expired')) into v_n
      from (
        select wc.outcome from public.work_claims wc
         where wc.lane_id = v_lane.id and wc.finished_at is not null
           and coalesce(wc.kind, 'fix') not in ('capture', 'fresh_eyes', 'upkeep')
           and coalesce(wc.outcome, '') not in ('skipped', 'gone', 'stopped', '')
           and wc.claimed_at > v_since and wc.claimed_at <= p_now
         order by wc.claimed_at desc
         limit v_streak
      ) c;
    if v_n >= v_streak then
      v_msg := 'Local lane "' || coalesce(v_lane.name, 'lane') || '" failed ' || v_n || ' times in a row, so Mushi paused that lane.';
      v_detail := jsonb_build_object('failures', v_n, 'threshold', v_streak, 'lane_id', v_lane.id, 'lane_name', v_lane.name, 'since', v_since);
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'lane:' || v_lane.id, 'failure_streak', v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'lane:' || v_lane.id, 'cause', 'failure_streak'));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'lane:' || v_lane.id, 'cause', 'failure_streak', 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end loop;
  return;
end;
$function$;
