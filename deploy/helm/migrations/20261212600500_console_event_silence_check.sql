-- =============================================================================
-- Migration: 20261212600500_console_event_silence_check
-- Purpose:   Say when the console stops sending product events (2026-12-07: none arrived for a day
--            and a half and nothing said so). Daily, with the shortfall check at 04:45 UTC:
--            mushi.console_event_silence_check() counts the self project's console events from the
--            SDK in the last 24 hours and the people who signed in to the console in that time
--            (not operators, not synthetic test accounts). People but no events writes a
--            'degraded' cron_runs row (job_name 'product-events:console'), shown on the console
--            health page. Counts only; it reads no event or account content.
--
--            Agent tabs declare automation, so the SDK never sends from them; operators are left
--            out so a day of agent work alone never raises it. A person who stays signed in does
--            not update last_sign_in_at, so a quiet day can pass unflagged: this catches the break
--            on the day a new sign-in shows it.
--
-- Verify:   select mushi.console_event_silence_check();  -- returns the events counted
--           select status, error_message from public.cron_runs where job_name = 'product-events:console' order by started_at desc limit 1;
-- Rollback: drop function mushi.console_event_silence_check(); and the cron command back to
--           'select mushi.product_event_shortfall_check();'.
-- =============================================================================

create or replace function mushi.console_event_silence_check()
returns integer
language plpgsql
security definer
set search_path = public, mushi
as $fn$
declare
  v_self   uuid;
  v_events integer;
  v_people integer;
begin
  select nullif(value, '')::uuid into v_self
    from public.mushi_runtime_config where key = 'self_project_id';
  if v_self is null then
    return 0;
  end if;

  select count(*) into v_events
    from public.product_events e
   where e.project_id = v_self
     and e.surface = 'console'
     and e.written_by = 'sdk'
     and e.received_at >= now() - interval '24 hours';

  select count(*) into v_people
    from auth.users u
   where u.last_sign_in_at >= now() - interval '24 hours'
     and u.deleted_at is null
     and coalesce((u.raw_app_meta_data ->> 'synthetic')::boolean, false) = false
     and not exists (select 1 from public.operator_users o where o.user_id = u.id)
     and not exists (select 1 from public.synthetic_accounts s where s.user_id = u.id);

  insert into public.cron_runs (job_name, trigger, started_at, finished_at, status, rows_affected, error_message, metadata)
  values (
    'product-events:console',
    'cron',
    now(),
    now(),
    case when v_people > 0 and v_events = 0 then 'degraded' else 'success' end,
    v_events,
    case when v_people > 0 and v_events = 0
      then v_people || ' people signed in to the console in the last 24 hours and it sent no product events'
    end,
    jsonb_build_object('events', v_events, 'people_signed_in', v_people, 'source', 'mushi.console_event_silence_check')
  );
  return v_events;
end;
$fn$;

revoke all on function mushi.console_event_silence_check() from public, anon, authenticated;

-- Run it with the existing daily shortfall check, not as a new job.
do $$
begin
  -- Nested: cron.job is only read where pg_cron is installed.
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'mushi-product-event-shortfall') then
      perform cron.alter_job(
        (select jobid from cron.job where jobname = 'mushi-product-event-shortfall'),
        command := 'select mushi.product_event_shortfall_check(); select mushi.console_event_silence_check();'
      );
    end if;
  end if;
end $$;
