-- 20261130173000_scorecard_views_by_referrer.sql
--
-- Growth showed 78 of 94 page views as "source unknown" (owner, 2026-11-30).
-- Checked against landing_page_views_daily (14 days to 2026-11-30): the
-- widget's "Powered by" link was attributed (13 views with src 'widget'),
-- so no tag was being dropped. The unknown rows had no ?src= and no
-- referrer host: 19 were /mushi-mushi/admin/version.txt (a file the docs 404
-- page rendered for, now refused by the beacon and by
-- _shared/landing-visits.ts). The rest cannot be told apart: the table has
-- no visit id, so a direct visit (about 14 were '/') looks the same as a later
-- page of a visit whose referrer the beacon dropped, since it sent the
-- referrer on the first page only. It now sends it on every page
-- (apps/docs/components/MushiSiteAnalytics.tsx), so later pages are
-- attributable from now on.
--
-- This re-declares gtm_daily_scorecard() so a page view without a ?src= tag
-- is labelled by the outside site it came from ('ref:github.com') instead of
-- 'unknown'. Signups keep their own vocabulary (first touch, else the
-- "How did you hear" answer); a 'ref:' row has page views only.
--
-- Forward-only, read-side only: no stored row changes. Rows recorded before
-- the beacon fix still lack the referrer on later pages and stay 'unknown'.
--
-- Based on the live definition (pg_get_functiondef, 2026-11-30), which
-- matches 20261114090000_funnel_real_reports_cookieless_visits.sql apart from
-- formatting. Only the views CTE's source expression changes.
--
-- Verify after apply:
--   select s ->> 'src', (s ->> 'page_views')::int
--   from jsonb_array_elements(public.gtm_daily_scorecard(14) -> 'by_src') s
--   order by 2 desc;   -- 'ref:<host>' rows appear; 'unknown' shrinks

create or replace function public.gtm_daily_scorecard(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_days  integer := greatest(1, least(coalesce(p_days, 14), 90));
  v_today date    := (now() at time zone 'utc')::date;
  v_start date;
  v_self  uuid;
begin
  v_start := v_today - (v_days - 1);

  select nullif(value, '')::uuid
    into v_self
    from public.mushi_runtime_config
   where key = 'self_project_id';

  return (
    with d as (
      select gs::date as day
      from generate_series(v_start::timestamp, v_today::timestamp, interval '1 day') as gs
    ),
    op as (
      select user_id from public.operator_users
    ),
    -- Builder signups, as company_funnel_weekly's people CTE: operators,
    -- synthetic accounts and tester-only accounts out. Source = first touch
    -- (the ?src= tag), else signup_source: the reverse of the weekly RPC
    -- (see 20261028210000_landing_page_views.sql).
    people as (
      select u.id,
             (u.created_at at time zone 'utc')::date as day,
             src.source
      from auth.users u
      cross join lateral (
        select coalesce(
                 nullif(u.raw_user_meta_data ->> 'signup_first_touch', ''),
                 nullif(nullif(u.raw_user_meta_data ->> 'signup_source', ''), 'unknown'),
                 'unknown') as source
      ) src
      where not exists (select 1 from op where op.user_id = u.id)
        and not exists (select 1 from public.synthetic_accounts sa where sa.user_id = u.id)
        and not (
          (   exists (select 1 from public.mushi_testers t where t.auth_user_id = u.id)
           or coalesce(u.raw_user_meta_data ->> 'signup_track', '') = 'tester')
          and not exists (select 1 from public.projects owned where owned.owner_id = u.id)
        )
    ),
    -- Page views without referrer spam. Spam rows stay in the table; they
    -- are only left out here. Source = the ?src= tag, else the outside
    -- site the visit came from as 'ref:<host>', else 'unknown' (no tag and
    -- no referrer: typed, bookmarked, or an app that sends none).
    views as (
      select v.day,
             coalesce(nullif(v.src, ''), 'ref:' || nullif(v.referrer_host, ''), 'unknown') as source,
             sum(v.views)::bigint as n
      from public.landing_page_views_daily v
      where v.day >= v_start
        and not public.is_spam_referrer_host(v.referrer_host)
      group by 1, 2
    ),
    spam as (
      select coalesce(sum(v.views), 0)::bigint as n
      from public.landing_page_views_daily v
      where v.day >= v_start
        and public.is_spam_referrer_host(v.referrer_host)
    ),
    signups as (
      select p.day, p.source
      from people p
      where p.day >= v_start
    ),
    -- One 'activated' row per organization (dedup key activated:<org>).
    -- The owner is the event's end user (resolveSelfEndUser keys
    -- external_user_id on auth.users.id); joining people drops operators.
    activated as (
      select (e.ts at time zone 'utc')::date as day, p.source
      from public.product_events e
      join public.end_users eu on eu.id = e.end_user_id
      join people p on p.id::text = eu.external_user_id
      where v_self is not null
        and e.project_id = v_self
        and e.event_name = 'activated'
        and e.ts >= v_start::timestamptz
        -- An activation emitted before classify-report knew the rule (the
        -- cli://wizard test on 2026-11-10) is left out when its report fails
        -- it. The row is kept; a report that is gone still counts.
        and not exists (
          select 1
          from public.reports r
          where r.id::text = e.properties ->> 'report_id'
            and not public.is_activation_candidate_report(r.source, r.custom_metadata, r.environment ->> 'url'))
    ),
    -- Outside projects, as company_funnel_weekly's proj CTE: owned by a
    -- person in people, organization owner not an operator, organization not
    -- complimentary (the owner's own apps).
    outside_projects as (
      select p.id, ppl.source
      from public.projects p
      join people ppl on ppl.id = p.owner_id
      left join public.organizations o on o.id = p.organization_id
      where not exists (select 1 from op where op.user_id = o.owner_id)
        and coalesce(o.billing_mode, '') <> 'complimentary'
    ),
    -- sdk_seen_live: one product event per host project ever (dedup key
    -- 'sdk_seen_live:<project id>'), written into the self project.
    seen_live as (
      select (e.ts at time zone 'utc')::date as day, op2.source
      from public.product_events e
      join outside_projects op2 on op2.id::text = e.properties ->> 'project_id'
      where v_self is not null
        and e.project_id = v_self
        and e.event_name = 'sdk_seen_live'
        and e.ts >= v_start::timestamptz
    ),
    sources as (
      select source from views
      union select source from signups
      union select source from activated
      union select source from seen_live
    )
    select jsonb_build_object(
      'window_start', v_start,
      'self_project_configured', v_self is not null,
      'spam_views_excluded', (select n from spam),
      'days', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'day', d.day,
                 'page_views',    coalesce((select sum(n) from views v where v.day = d.day), 0),
                 'signups',       (select count(*) from signups s where s.day = d.day),
                 'sdk_seen_live', (select count(*) from seen_live l where l.day = d.day),
                 'activated',     (select count(*) from activated a where a.day = d.day))
               order by d.day)
        from d), '[]'::jsonb),
      'by_src', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'src', s.source,
                 'page_views',    coalesce((select sum(n) from views v where v.source = s.source), 0),
                 'signups',       (select count(*) from signups x where x.source = s.source),
                 'sdk_seen_live', (select count(*) from seen_live l where l.source = s.source),
                 'activated',     (select count(*) from activated a where a.source = s.source))
               order by s.source)
        from sources s), '[]'::jsonb)
    )
  );
end;
$fn$;

revoke all on function public.gtm_daily_scorecard(integer) from public, anon, authenticated;
grant execute on function public.gtm_daily_scorecard(integer) to service_role;

notify pgrst, 'reload schema';
