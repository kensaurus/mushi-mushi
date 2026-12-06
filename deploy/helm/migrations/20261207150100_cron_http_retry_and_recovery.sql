-- =============================================================================
-- A scheduled job that got no answer is tried again, and stops reading "No answer"
-- once it answers (2026-12-06, release 8, console pass R6-CRON).
--
-- 1. Retry once. A call that got no response, timed out or could not connect, for a
--    job that never recorded a run of its own after the call, is posted again by the
--    next watchdog sweep (every 10 minutes) with the same body and the same poster.
--    A job that did start is never posted twice: its own row says how it went. Only
--    one retry per call (attempt 2 is never retried). Calls made before this migration
--    have no stored body and are not retried.
--
-- 2. Recovery. The watchdog wrote a `success` http row only when no http row existed in
--    the last hour, so one "no answer" kept the job on "No answer within the time limit"
--    while its next calls answered (ops-sweep answered 202 every 5 minutes and still read
--    so). Now a window of answered calls writes `success` whenever the job's newest http
--    row is not a success. A window whose only problem calls were retried writes nothing:
--    the retry's own answer decides.
--
-- ROLLBACK: re-run the three functions from 20261205613700_cron_watchdog_survives_restart.sql;
--   alter table mushi.edge_function_calls drop column if exists body, drop column if exists
--   via, drop column if exists timeout_ms, drop column if exists attempt,
--   drop column if exists retried_as;
-- =============================================================================

alter table mushi.edge_function_calls
  add column if not exists body jsonb,
  add column if not exists via text not null default 'cron_http_post',
  add column if not exists timeout_ms integer,
  add column if not exists attempt smallint not null default 1,
  add column if not exists retried_as bigint;

create or replace function mushi.cron_http_post(fn_name text, body jsonb default '{}'::jsonb, timeout_ms integer default 150000)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'net'
as $function$
declare
  v_url text := public.mushi_runtime_supabase_url();
  v_auth text := public.mushi_internal_auth_header();
  v_id bigint;
begin
  if v_url is null or v_auth is null then
    return null;
  end if;
  select net.http_post(
    url := v_url || '/functions/v1/' || fn_name,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', v_auth),
    body := body,
    timeout_milliseconds := timeout_ms
  ) into v_id;
  insert into mushi.edge_function_calls (request_id, fn_name, body, via, timeout_ms)
  values (v_id, fn_name, body, 'cron_http_post', timeout_ms)
  on conflict (request_id) do update
    set fn_name = excluded.fn_name, called_at = now(), checked_at = null,
        body = excluded.body, via = excluded.via, timeout_ms = excluded.timeout_ms,
        attempt = 1, retried_as = null;
  return v_id;
end;
$function$;

create or replace function mushi.edge_function_post(fn_name text, body jsonb)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'net'
as $function$
declare
  v_url text;
  v_key text;
  request_id bigint;
begin
  select value into v_url from public.mushi_runtime_config where key = 'supabase_url';
  select value into v_key from public.mushi_runtime_config where key = 'service_role_key';
  if v_url is null or v_url = '' then
    raise exception 'mushi.edge_function_post: mushi_runtime_config.supabase_url missing';
  end if;
  if v_key is null or v_key = '' then
    raise exception 'mushi.edge_function_post: mushi_runtime_config.service_role_key missing (mirror MUSHI_INTERNAL_CALLER_SECRET here)';
  end if;
  select net.http_post(
    url := v_url || '/functions/v1/' || fn_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key,
      'X-Mushi-Internal', 'cron'
    ),
    body := body,
    timeout_milliseconds := 300000
  ) into request_id;
  insert into mushi.edge_function_calls (request_id, fn_name, body, via, timeout_ms)
  values (request_id, fn_name, body, 'edge_function_post', 300000)
  on conflict on constraint edge_function_calls_pkey do update
    set fn_name = excluded.fn_name, called_at = now(), checked_at = null,
        body = excluded.body, via = excluded.via, timeout_ms = excluded.timeout_ms,
        attempt = 1, retried_as = null;
  return request_id;
end;
$function$;

create or replace function mushi.edge_call_watchdog()
returns integer
language plpgsql
security definer
set search_path to 'public', 'net', 'mushi'
as $function$
declare
  v_rows integer := 0;
  v_new bigint;
  r record;
begin
  -- 1. Retry once: no answer, and the job never recorded a run of its own after the call.
  for r in
    select c.request_id, c.fn_name, c.body, c.via, c.timeout_ms
      from mushi.edge_function_calls c
      left join net._http_response x
             on x.id = c.request_id
            and x.created >= c.called_at - interval '1 minute'
     where c.checked_at is null
       and c.attempt = 1
       and c.retried_as is null
       and c.body is not null
       and (x.id is not null or c.called_at < now() - interval '30 minutes')
       and (x.id is null or coalesce(x.timed_out, false) or (x.error_msg is not null and x.status_code is null))
       and not exists (
             select 1 from public.cron_runs own
              where own.job_name = c.fn_name
                and own.started_at >= c.called_at - interval '5 seconds'
           )
     order by c.called_at
     limit 20
       for update of c skip locked
  loop
    v_new := case
      when r.via = 'edge_function_post' then mushi.edge_function_post(r.fn_name, r.body)
      else mushi.cron_http_post(r.fn_name, r.body, coalesce(r.timeout_ms, 150000))
    end;
    if v_new is not null then
      update mushi.edge_function_calls set attempt = 2 where request_id = v_new;
      update mushi.edge_function_calls set retried_as = v_new where request_id = r.request_id;
    end if;
  end loop;

  -- 2. Settle the calls that answered (or never will) into one http row per function.
  with due as (
    select c.request_id,
           c.fn_name,
           c.called_at,
           r2.status_code,
           coalesce(r2.timed_out, false) as timed_out,
           r2.error_msg,
           (r2.id is not null)           as has_response,
           (c.retried_as is not null)    as retried
      from mushi.edge_function_calls c
      -- Only a response written after the call answers it: after a restart
      -- the same id can belong to an older request.
      left join net._http_response r2
             on r2.id = c.request_id
            and r2.created >= c.called_at - interval '1 minute'
     where c.checked_at is null
       and (r2.id is not null or c.called_at < now() - interval '30 minutes')
       for update of c skip locked
  ),
  per_fn as (
    select fn_name,
           count(*)                                                        as calls,
           count(*) filter (where status_code between 200 and 299)         as ok,
           count(*) filter (where has_response and not timed_out and error_msg is null
                              and (status_code is null or status_code not between 200 and 299)) as failed,
           count(*) filter (where not retried and (timed_out or error_msg is not null or not has_response)) as unknown,
           count(*) filter (where retried)                                 as retried,
           min(called_at)                                                  as first_at,
           jsonb_agg(distinct status_code) filter (where status_code is not null) as codes,
           (array_agg(error_msg order by called_at desc) filter (where error_msg is not null and not retried))[1] as last_error
      from due
     group by fn_name
  ),
  ins as (
    insert into public.cron_runs (job_name, trigger, started_at, finished_at, status, rows_affected, error_message, metadata)
    select 'http:' || p.fn_name,
           'cron',
           p.first_at,
           now(),
           case when p.failed > 0 then 'error' when p.unknown > 0 then 'degraded' else 'success' end,
           p.calls,
           case
             when p.failed > 0
               then p.failed || ' of ' || p.calls || ' calls returned non-2xx ' || coalesce(p.codes::text, '')
             when p.unknown > 0
               then p.unknown || ' of ' || p.calls || ' calls timed out or got no response'
                    || coalesce(': ' || left(p.last_error, 200), '')
           end,
           jsonb_build_object(
             'calls', p.calls, 'ok', p.ok, 'failed', p.failed, 'unknown', p.unknown, 'retried', p.retried,
             'status_codes', p.codes, 'source', 'mushi.edge_call_watchdog'
           )
      from per_fn p
     where p.failed > 0
        or p.unknown > 0
        or (p.ok > 0 and (
             not exists (
               select 1 from public.cron_runs cr
                where cr.job_name = 'http:' || p.fn_name
                  and cr.started_at > now() - interval '1 hour'
             )
             -- Recovery: the job answers again after a problem row.
             or coalesce((
               select cr.status from public.cron_runs cr
                where cr.job_name = 'http:' || p.fn_name
                order by cr.started_at desc
                limit 1
             ), 'success') <> 'success'
           ))
    returning 1
  ),
  marked as (
    update mushi.edge_function_calls c
       set checked_at = now()
      from due
     where c.request_id = due.request_id
    returning 1
  )
  select (select count(*) from ins) into v_rows
    from (select count(*) from marked) m;

  -- A run that never reported back: the worker stopped before finish()/fail().
  update public.cron_runs
     set status        = 'error',
         finished_at   = started_at,
         error_message = 'Stopped without finishing: no result came back within 30 minutes '
                         || '(the worker was stopped or hit its time limit). The next run starts fresh.',
         metadata      = coalesce(metadata, '{}'::jsonb)
                         || jsonb_build_object('settled_by', 'mushi.edge_call_watchdog', 'settled_at', now())
   where status = 'running'
     and started_at < now() - interval '30 minutes';

  delete from mushi.edge_function_calls where called_at < now() - interval '3 days';
  return v_rows;
end;
$function$;

revoke all on function mushi.cron_http_post(text, jsonb, integer) from public, anon, authenticated;
revoke all on function mushi.edge_function_post(text, jsonb) from public, anon, authenticated;
revoke all on function mushi.edge_call_watchdog() from public, anon, authenticated;
