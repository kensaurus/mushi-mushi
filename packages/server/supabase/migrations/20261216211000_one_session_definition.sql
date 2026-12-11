-- ============================================================================
-- FILE: 20261216211000_one_session_definition.sql
-- PURPOSE: One session definition, one window, one person, one path
--          (console review r8 #13 #14 #30, 2026-12-11). CREATE OR REPLACE with
--          the same signatures; both summaries stay service-role only.
--
--   App session   an end_user_sessions row with is_bot false.
--   N-day window  UTC midnight N-1 days ago: today plus the N-1 days before,
--                 the start every bug count and /reports?days=N use
--                 (_shared/report-list-filters.ts reportWindowStartIso,
--                 _shared/app-sessions.ts). Both functions used now() - N
--                 days, so Overview's "this week" (941) was not Home's (750)
--                 and its sparkline had 8 day bars.
--
--   1. app_route_key(text)                                       NEW
--      The console moved from kensaur.us/mushi-mushi/admin to its own host
--      (ADR 0091); "/mushi-mushi/admin/reports" and "/reports" are one page.
--      Read side only: stored rows keep their path. Same rule as
--      _shared/app-sessions.ts canonicalRoute (a vitest checks they agree).
--
--   2. org_portfolio_summary(p_org_id)                           REPLACED
--      sessions_7d / users_7d over the 7-day window. dau_spark gains
--      `sessions` per UTC day (the card's "Sessions a day" bars, which add up
--      to sessions_7d); `dau` stays: distinct devices that day.
--
--   3. project_activity_summary(p_project_id, p_window_days)     REPLACED
--      The N-day window. A session is signed in when it carries an
--      end_user_id (a verified user token) or when the app named the person
--      in that session with identify() (a product_events row of the same
--      session with an end_user_id). The console calls identify() but sends
--      no user token, so User activity read "0 identified" beside Users &
--      funnels' "10 identified". top_routes groups by app_route_key.
-- ============================================================================

-- ── 1. app_route_key ────────────────────────────────────────────────────────
create or replace function public.app_route_key(p_route text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $rk$
  select case
    when p_route ~ '^/mushi-mushi/admin(/|$)'
      then coalesce(nullif(regexp_replace(p_route, '^/mushi-mushi/admin', ''), ''), '/')
    else p_route
  end
$rk$;

comment on function public.app_route_key(text) is
  'One page, one path: folds the console''s old base path /mushi-mushi/admin (ADR 0091) into the page path. Read side only. Mirrors _shared/app-sessions.ts canonicalRoute.';

revoke all on function public.app_route_key(text) from public, anon, authenticated;
grant execute on function public.app_route_key(text) to service_role;

-- ── 2. org_portfolio_summary ────────────────────────────────────────────────
create or replace function public.org_portfolio_summary(
  p_org_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $port$
declare
  -- "This week": today and the 6 days before, from UTC midnight (app-sessions.ts).
  v_window_start timestamptz := (date_trunc('day', now() at time zone 'utc') - interval '6 days') at time zone 'utc';
  v_open_statuses constant text[] := array['new','queued','pending','submitted','classified','triaged','grouped','reopened'];
  v_result jsonb;
begin
  with projects_for_org as (
    select id, name, slug, created_at
    from projects
    where organization_id = p_org_id
  ),
  per_project as (
    select
      p.id,
      p.name,
      p.name as label,
      p.slug,
      coalesce((
        select count(*)
        from end_user_sessions s
        where s.project_id = p.id and s.started_at >= v_window_start and not s.is_bot
      ), 0) as sessions_7d,
      coalesce((
        select count(distinct reporter_token_hash)
        from end_user_sessions s
        where s.project_id = p.id and s.started_at >= v_window_start and not s.is_bot
      ), 0) as users_7d,
      coalesce((
        select count(*)
        from reports r
        where r.project_id = p.id and r.status = any(v_open_statuses)
      ), 0) as open_reports,
      coalesce((
        select count(*)
        from reports r
        where r.project_id = p.id
          and r.status = any(v_open_statuses)
          and r.severity = 'critical'
      ), 0) as critical_reports,
      (select max(created_at) from reports where project_id = p.id) as last_report_at,
      -- Freshest SDK heartbeat across this project's live API keys.
      (
        select max(k.last_seen_at)
        from project_api_keys k
        where k.project_id = p.id
          and k.is_active = true
      ) as last_seen_at,
      coalesce((
        select jsonb_agg(jsonb_build_object('day', d, 'sessions', n, 'dau', c) order by d)
        from (
          select (started_at at time zone 'utc')::date as d,
                 count(*)                            as n,
                 count(distinct reporter_token_hash) as c
          from end_user_sessions
          where project_id = p.id and started_at >= v_window_start and not is_bot
          group by 1
        ) spark
      ), '[]'::jsonb) as dau_spark
    from projects_for_org p
  )
  select into v_result jsonb_agg(
    jsonb_build_object(
      'project_id',       pp.id,
      'name',             pp.name,
      'label',            pp.label,
      'slug',             pp.slug,
      'sessions_7d',      pp.sessions_7d,
      'users_7d',         pp.users_7d,
      'open_reports',     pp.open_reports,
      'critical_reports', pp.critical_reports,
      'last_report_at',   pp.last_report_at,
      'last_seen_at',     pp.last_seen_at,
      'dau_spark',        pp.dau_spark
    )
  )
  from per_project pp;

  return coalesce(v_result, '[]'::jsonb);
end;
$port$;

-- ── 3. project_activity_summary ─────────────────────────────────────────────
create or replace function public.project_activity_summary(
  p_project_id uuid,
  p_window_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $act$
declare
  -- Today and the N-1 days before, from UTC midnight (app-sessions.ts).
  v_window_start timestamptz := (date_trunc('day', now() at time zone 'utc') - (greatest(coalesce(p_window_days, 30), 1) - 1) * interval '1 day') at time zone 'utc';
  v_open_statuses constant text[] := array['new','queued','pending','submitted','classified','triaged','grouped','reopened'];
  v_result jsonb;
begin
  with
  -- Sessions in which the app named the person with identify(): product events of that session.
  named_sessions as (
    select e.session_id, (array_agg(e.end_user_id order by e.ts))[1] as end_user_id
    from product_events e
    where e.project_id = p_project_id
      and e.ts >= v_window_start
      and e.session_id is not null
      and e.end_user_id is not null
    group by e.session_id
  ),
  human_sessions as (
    select s.*, coalesce(s.end_user_id, n.end_user_id) as person_id
    from end_user_sessions s
    left join named_sessions n on n.session_id = s.session_id
    where s.project_id = p_project_id
      and s.started_at >= v_window_start
      and not s.is_bot
  ),
  session_stats as (
    select
      count(*)                                                   as total_sessions,
      count(*) filter (where ended_at is not null)              as completed_sessions,
      count(distinct reporter_token_hash)                        as unique_devices,
      count(distinct person_id) filter (where person_id is not null) as identified_users,
      round(avg(page_view_count))::int                          as avg_page_views,
      round(avg(
        extract(epoch from coalesce(ended_at, last_seen_at) - started_at) / 60.0
      ))::int                                                    as avg_session_minutes
    from human_sessions
  ),
  dau_series as (
    select
      date_trunc('day', started_at at time zone 'utc') at time zone 'utc' as day,
      count(distinct reporter_token_hash) as dau
    from human_sessions
    group by 1
    order by 1
  ),
  top_routes as (
    select
      public.app_route_key(pv.route) as route,
      count(*) as views
    from session_page_views pv
    where pv.project_id = p_project_id
      and pv.ts >= v_window_start
      and pv.route is not null
      -- Page views written before is_bot existed: drop those of bot sessions.
      and not exists (
        select 1
        from end_user_sessions s
        where s.project_id = pv.project_id
          and s.session_id = pv.session_id
          and s.is_bot
      )
    group by 1
    order by views desc
    limit 10
  ),
  report_counts as (
    -- total: reports received in the window. open / critical / high: reports
    -- still open now, any age — the set /reports?status=open lists.
    select
      (select count(*) from reports
        where project_id = p_project_id
          and created_at >= v_window_start
          and status not in ('dismissed'))                       as total_reports,
      count(*)                                                    as open_reports,
      count(*) filter (where severity = 'critical')              as critical_reports,
      count(*) filter (where severity = 'high')                  as high_reports
    from reports
    where project_id = p_project_id
      and status = any(v_open_statuses)
  ),
  user_type_split as (
    select
      count(*) filter (where person_id is not null) as identified_sessions,
      count(*) filter (where person_id is null)     as anonymous_sessions,
      count(distinct person_id) filter (where person_id is not null) as identified_people,
      count(distinct reporter_token_hash) filter (where person_id is null) as anonymous_devices
    from human_sessions
  )
  select into v_result jsonb_build_object(
    'window_days',        p_window_days,
    'sessions',           s.total_sessions,
    'completed_sessions', s.completed_sessions,
    'unique_devices',     s.unique_devices,
    'identified_users',   s.identified_users,
    'avg_page_views',     coalesce(s.avg_page_views, 0),
    'avg_session_minutes',coalesce(s.avg_session_minutes, 0),
    'dau_series',         coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'dau', d.dau) order by d.day) from dau_series d), '[]'::jsonb),
    'top_routes',         coalesce((select jsonb_agg(jsonb_build_object('route', r.route, 'views', r.views) order by r.views desc) from top_routes r), '[]'::jsonb),
    'reports',            jsonb_build_object(
                            'total',    rc.total_reports,
                            'open',     rc.open_reports,
                            'critical', rc.critical_reports,
                            'high',     rc.high_reports
                          ),
    'user_split',         jsonb_build_object(
                            'identified',        ut.identified_sessions,
                            'anonymous',         ut.anonymous_sessions,
                            'identified_people', ut.identified_people,
                            'anonymous_devices', ut.anonymous_devices
                          )
  )
  from session_stats s, report_counts rc, user_type_split ut;

  return coalesce(v_result, '{}'::jsonb);
end;
$act$;

revoke execute on function public.project_activity_summary(uuid, integer) from public, anon, authenticated;
grant execute on function public.project_activity_summary(uuid, integer) to service_role;
revoke execute on function public.org_portfolio_summary(uuid) from public, anon, authenticated;
grant execute on function public.org_portfolio_summary(uuid) to service_role;
