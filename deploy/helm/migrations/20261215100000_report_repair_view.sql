-- =============================================================================
-- report_repair: how each report was repaired, derived and never stored (ADR 0131)
--
-- docs/experience/repair.md records a repair on axes apart from the breakdown: who noticed it
-- first, who fixed it, by which path, when, and what the person was told. Until now the doc said
-- "derived" with no code behind it. This view derives the axes a report can show from what Mushi
-- Mushi already stores, so nothing is stored twice:
--
--   initiator   reports.reporter_kind: end_user -> user, operator -> owner, agent -> agent,
--               machine -> system. NULL on rows stored before 2026-12-07 with no kind (the
--               backfill gap named in promise-map N7). other_user is never derived.
--   path        dismissed for a reason that is not a breakdown (duplicate, spam, false alarm,
--               sample data, moved to another app) -> NULL; dismissed otherwise -> none;
--               reopened -> NULL (the repair did not hold); a fix attempt that shipped
--               (fix_attempts.shipped_at) -> agent_fix; fixed, resolved or verified with no
--               shipped attempt -> owner_fix (a team member marked it fixed); else NULL (not
--               repaired yet). The in-app paths (in place, guided, fallback, auto) and support
--               escalation leave no report row, so the view never emits them.
--   repairer    agent_fix -> agent, owner_fix -> owner, else NULL.
--   timing      agent_fix and owner_fix -> later (a code fix never lands in the session it broke
--               in); none -> never; else NULL. immediate and same_session are not observable here.
--   visibility  only for an end user's report with a path, from the notices that reached the
--               reporter themself: reporter_notifications (in the app) and notification_deliveries
--               (email, push; a reporter with in-app updates off has only these), status 'sent',
--               the report's own reporter_token_hash (a follower's copy does not count; held,
--               pending, failed, skipped and deferred never reached anyone):
--                 none:  a dismissed / closed notice -> acknowledged, else silent;
--                 else:  merged AND (fixed or released) -> narrated, one of them -> acknowledged,
--                        neither -> silent.
--   decided_by  fix_decisions.decided_by_kind of the shipped attempt (ADR 0124: who merged or
--               folded it), apart from who wrote the code.
-- Facts beside the axes: the shipped attempt, shipped_at, live_at (fix-live.ts), repaired_at,
-- and when the reporter first heard merged and fixed.
--
-- The same rules in TypeScript, tested without a database:
-- packages/server/supabase/functions/_shared/report-repair.ts (report-repair.test.ts pins the
-- values in this file to it).
--
-- ACCESS: security_invoker, so the invoker's own privileges and RLS on reports, fix_attempts,
-- fix_decisions, reporter_notifications and notification_deliveries apply (the last is deny-all
-- for everyone but the service role). fix_decisions is service-role only (ADR 0124,
-- 20261207100000), so the view is granted to the service role only: a grant to authenticated
-- would only fail with "permission denied for table fix_decisions". Grant it to members together
-- with a member read on fix_decisions, if that is ever decided (ADR 0124).
-- The console reads it through GET /v1/admin/reports/:id, which checks project access first.
-- Never granted to anon.
--
-- ADDITIVE: one view. Nothing else changes.
--
-- ROLLBACK:
--   drop view if exists public.report_repair;
-- Verify after apply:
--   select has_table_privilege('anon', 'public.report_repair', 'select');                 -- false
--   select (select count(*) from public.report_repair) = (select count(*) from public.reports);
--                                                                                         -- true
--   select path, repairer, timing, visibility, count(*) from public.report_repair
--    group by 1, 2, 3, 4 order by 5 desc;
-- =============================================================================

create or replace view public.report_repair
with (security_invoker = true) as
select
  f.report_id,
  f.project_id,
  f.initiator,
  case f.path
    when 'agent_fix' then 'agent'
    when 'owner_fix' then 'owner'
  end as repairer,
  f.path,
  case
    when f.path in ('agent_fix', 'owner_fix') then 'later'
    when f.path = 'none' then 'never'
  end as timing,
  case
    when f.path is null or f.initiator is distinct from 'user' then null
    when f.path = 'none' then
      case when f.told_closed_at is not null then 'acknowledged' else 'silent' end
    when f.told_merged_at is not null and f.told_fixed_at is not null then 'narrated'
    when f.told_merged_at is not null or f.told_fixed_at is not null then 'acknowledged'
    else 'silent'
  end as visibility,
  f.decided_by,
  f.fix_attempt_id,
  f.shipped_at,
  f.live_at,
  case f.path
    when 'agent_fix' then coalesce(f.live_at, f.shipped_at)
    when 'owner_fix' then f.fixed_at
    when 'none' then f.closed_at
  end as repaired_at,
  f.told_merged_at,
  f.told_fixed_at
from (
  select
    r.id as report_id,
    r.project_id,
    case r.reporter_kind
      when 'end_user' then 'user'
      when 'operator' then 'owner'
      when 'agent' then 'agent'
      when 'machine' then 'system'
    end as initiator,
    case
      when r.status = 'dismissed'
       and r.closed_reason in ('duplicate', 'spam', 'false_alarm', 'sample_data', 'moved_to_other_app')
        then null
      when r.status = 'dismissed' then 'none'
      when r.status = 'reopened' then null
      when a.id is not null then 'agent_fix'
      when r.status in ('fixed', 'resolved', 'verified') then 'owner_fix'
    end as path,
    d.decided_by_kind as decided_by,
    a.id as fix_attempt_id,
    a.shipped_at,
    a.live_at,
    r.fixed_at,
    r.closed_at,
    n.told_merged_at,
    n.told_fixed_at,
    n.told_closed_at
  from public.reports r
  left join lateral (
    select fa.id, fa.shipped_at, fa.live_at
      from public.fix_attempts fa
     where fa.report_id = r.id
       and fa.shipped_at is not null
     order by fa.shipped_at desc
     limit 1
  ) a on true
  left join public.fix_decisions d on d.fix_attempt_id = a.id
  left join lateral (
    select
      min(t.at) filter (where t.notification_type = 'merged') as told_merged_at,
      min(t.at) filter (where t.notification_type in ('fixed', 'released')) as told_fixed_at,
      min(t.at) filter (where t.notification_type in ('dismissed', 'closed')) as told_closed_at
      from (
        -- In the app (the widget's updates)...
        select rn.notification_type, coalesce(rn.sent_at, rn.released_at, rn.created_at) as at
          from public.reporter_notifications rn
         where rn.report_id = r.id
           and rn.reporter_token_hash = r.reporter_token_hash
           and rn.status = 'sent'
        union all
        -- ...and by email or push: a reporter with in-app updates off has only these.
        select nd.notification_type, coalesce(nd.sent_at, nd.created_at) as at
          from public.notification_deliveries nd
         where nd.report_id = r.id
           and nd.reporter_token_hash = r.reporter_token_hash
           and nd.status = 'sent'
      ) t
  ) n on true
) f;

revoke all on public.report_repair from anon, authenticated;
grant select on public.report_repair to service_role;

comment on view public.report_repair is
  'How each report was repaired (docs/experience/repair.md): initiator, repairer, path, timing, visibility, derived from reports, fix_attempts (shipped_at, live_at), fix_decisions and the notices that reached the reporter (reporter_notifications, notification_deliveries). Nothing stored. Rules mirrored in _shared/report-repair.ts. security_invoker; fix_decisions is service-role only, so today only the service role can read it.';

notify pgrst, 'reload schema';
