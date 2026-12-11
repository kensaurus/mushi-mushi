-- A folder review runs on the server. The site-check tick also resumes one
-- whose lease has ended, so the cron must wake when that is the only work.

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
    from public.ux_runs r
    where r.kind = 'scorecard'
      and r.status = 'running'
      and r.current_progress->>'kind' = 'upload_review'
  )
  or exists (
    select 1
    from public.project_settings s
    where s.screens_recheck_after_deploy
      and s.screens_recheck_by is not null
  )
$$;

revoke all on function mushi.ux_site_check_has_work() from public, anon, authenticated;
