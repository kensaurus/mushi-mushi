-- Cron health stays honest across a database restart, and a run that never
-- reported back stops reading "running" forever.
--
-- 1. pg_net keeps its request ids in an unlogged table, so a Postgres restart
--    starts them again from 1. mushi.edge_function_calls is keyed by that id
--    and keeps rows for 3 days, so after the restart of 2026-12-04 09:01 UTC
--    almost every new call collided with an old row and `on conflict do
--    nothing` dropped it: the watchdog went from about 182 tracked calls an
--    hour to 2, and cron health went quiet while jobs kept running. A reused id
--    now replaces the old row (that call was checked long ago: the watchdog
--    settles every call within 30 minutes), and the watchdog only accepts a
--    response written after the call, so an old response is never read as the
--    answer to a new call.
--
-- 2. startCronRun() writes a 'running' row before the job body runs. When the
--    worker is stopped mid-run (time limit, deploy, restart) nothing finishes
--    that row, so the job read "running" from that day on (fix-verifier since
--    2026-12-01 18:24 UTC; 29 such rows across 8 jobs). No job has taken more
--    than 5 minutes in 60 days, so the watchdog now settles a 'running' row
--    older than 30 minutes as an error with a plain reason. finished_at stays
--    at started_at, so a settled old run never sorts as the latest finish.
--
-- 3. cron_http_post waited 30 seconds by default, shorter than many jobs'
--    normal run (ci-jobs-collector 30-72 s, fix-verifier up to 91 s,
--    agent-pr-review 20-54 s). pg_net gave up, the watchdog logged
--    "timed out", and the job's own run had succeeded: most of 2,112
--    'degraded' rows in 14 days. The default is now 150 seconds, the edge
--    request limit (inventory-propose already passed 150000). Jobs that pass
--    their own timeout keep it.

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
  insert into mushi.edge_function_calls (request_id, fn_name)
  values (v_id, fn_name)
  on conflict (request_id) do update
    set fn_name = excluded.fn_name, called_at = now(), checked_at = null;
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
  insert into mushi.edge_function_calls (request_id, fn_name)
  values (request_id, fn_name)
  on conflict on constraint edge_function_calls_pkey do update
    set fn_name = excluded.fn_name, called_at = now(), checked_at = null;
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
begin
  with due as (
    select c.request_id,
           c.fn_name,
           c.called_at,
           r.status_code,
           coalesce(r.timed_out, false) as timed_out,
           r.error_msg,
           (r.id is not null)           as has_response
      from mushi.edge_function_calls c
      -- Only a response written after the call answers it: after a restart
      -- the same id can belong to an older request.
      left join net._http_response r
             on r.id = c.request_id
            and r.created >= c.called_at - interval '1 minute'
     where c.checked_at is null
       and (r.id is not null or c.called_at < now() - interval '30 minutes')
       for update of c skip locked
  ),
  per_fn as (
    select fn_name,
           count(*)                                                        as calls,
           count(*) filter (where status_code between 200 and 299)         as ok,
           count(*) filter (where has_response and not timed_out and error_msg is null
                              and (status_code is null or status_code not between 200 and 299)) as failed,
           count(*) filter (where timed_out or error_msg is not null or not has_response)      as unknown,
           min(called_at)                                                  as first_at,
           jsonb_agg(distinct status_code) filter (where status_code is not null) as codes,
           (array_agg(error_msg order by called_at desc) filter (where error_msg is not null))[1] as last_error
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
             'calls', p.calls, 'ok', p.ok, 'failed', p.failed, 'unknown', p.unknown,
             'status_codes', p.codes, 'source', 'mushi.edge_call_watchdog'
           )
      from per_fn p
     where p.failed > 0
        or p.unknown > 0
        or not exists (
             select 1 from public.cron_runs cr
              where cr.job_name = 'http:' || p.fn_name
                and cr.started_at > now() - interval '1 hour'
           )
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
