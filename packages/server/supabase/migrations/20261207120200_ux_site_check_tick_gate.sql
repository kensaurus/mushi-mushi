-- ============================================================================
-- The site-check tick calls the edge only when there is work (2026-12-05).
--
-- mushi-ux-site-check-tick (20261201120000) posts to
-- api-loop/v1/internal/ux-site-check/tick every minute, 1,440 edge calls a day,
-- each reading ux_runs and project_settings. The tick has work in exactly two
-- cases (ux-site-check.ts):
--   1. a running scorecard run whose progress kind is site_check (picked up
--      again, or stopped after 3 hours);
--   2. an app with screens_recheck_after_deploy on and a person set in
--      screens_recheck_by (recheckAfterDeploys skips every other row).
-- On the hosted database 2026-12-05 both counts were 0, so every call did
-- nothing. Same guard pattern as 20261111091825 (plugin-dispatch-retry,
-- qa-story-runner): same job name, same schedule, same call, only the WHERE
-- is new. Case 1 reads the partial index from 20261201120000.
-- Rollback: cron.alter_job back to the command in 20261201120000 (no WHERE).
-- ============================================================================

create or replace function mushi.ux_site_check_has_work()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.ux_runs r
    where r.kind = 'scorecard'
      and r.status = 'running'
      and r.current_progress->>'kind' = 'site_check'
  )
  or exists (
    select 1
    from public.project_settings s
    where s.screens_recheck_after_deploy
      and s.screens_recheck_by is not null
  )
$$;

revoke all on function mushi.ux_site_check_has_work() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'mushi-ux-site-check-tick') then
    perform cron.alter_job(
      (select jobid from cron.job where jobname = 'mushi-ux-site-check-tick'),
      command := $cmd$select mushi.cron_http_post('api-loop/v1/internal/ux-site-check/tick', jsonb_build_object('trigger', 'cron')) where mushi.ux_site_check_has_work();$cmd$
    );
  end if;
end
$$;
