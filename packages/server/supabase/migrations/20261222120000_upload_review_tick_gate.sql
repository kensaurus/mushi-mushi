-- ============================================================================
-- The minute tick also wakes for a dropped folder's review (2026-12-22).
--
-- A folder of screenshots dropped on Screens is now reviewed by the server
-- (api/routes/ux-upload-review.ts), driven by the website check's minute tick.
-- That job posts to the edge only while mushi.ux_site_check_has_work() says
-- so (20261207120200), and the function knew two cases. This adds two:
--   3. a running folder review that has fully arrived (phase reviewing or
--      closing): it is picked up again when no loop holds it;
--   4. a folder nobody started 15 minutes after it was opened: the tick starts
--      it when every picture arrived, and else ends it after an hour and gives
--      its budget back.
-- A folder sent in the last 15 minutes wakes nothing. The job, its schedule and its call
-- stay as they are. Without this migration a review still starts at once, but
-- one that loses its worker is not picked up again.
-- Case 3 and 4 read the partial index from 20261201120000 (running scorecard
-- runs). Rollback: create the function again as in 20261207120200.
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
      and (
        r.current_progress->>'kind' = 'site_check'
        or (
          r.current_progress->>'kind' = 'upload_review'
          and (
            r.current_progress->>'phase' in ('reviewing', 'closing')
            or r.started_at < now() - interval '15 minutes'
          )
        )
      )
  )
  or exists (
    select 1
    from public.project_settings s
    where s.screens_recheck_after_deploy
      and s.screens_recheck_by is not null
  )
$$;

revoke all on function mushi.ux_site_check_has_work() from public, anon, authenticated;
