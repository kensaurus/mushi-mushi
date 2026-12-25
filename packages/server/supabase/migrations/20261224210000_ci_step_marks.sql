-- =============================================================================
-- 20261224210000_ci_step_marks
--
-- The ci-sync pass hands its work out in steps, each in a worker of its own (ci-step, ADR 0157).
-- A worker over its computing time ends without a word, so every step notes itself here before it
-- starts: one row per key, held for `lease_until`.
--
--   key 'pass'            the pass itself; payload.next = the step the next pass starts with
--   key 'attempts', ...   one per kind of step
--   key 'pr-check:<id>'   one check of a pull request; payload = the parts already done
--
--   claim_ci_step   takes a key when nobody holds it. A lease that ran out was never ended, so the
--                   worker behind it was cut: `cuts` counts that when it was a step (p_step).
--                   p_force: a person or GitHub asked again. On a free key it starts from nothing;
--                   on a held one it sets `again`, and the holder's end leaves the key to be redone
--                   (the next claim answers `again`).
--   end_ci_step     the orderly end, errors included: no cut is counted. With a payload more parts
--                   follow; without one the row of a check goes.
--   cut_ci_step     the platform said the worker was cut: its lease ends now, not in minutes.
--
-- ADDITIVE and idempotent: apply BEFORE deploying ci-step, ci-sync, api and the GitHub webhook.
-- RLS on with no policy, and no grant to anon or authenticated: the service role only.
--
-- Rollback (after the functions are back on the version before):
--   drop function if exists public.cut_ci_step(uuid);
--   drop function if exists public.end_ci_step(text, uuid, jsonb);
--   drop function if exists public.claim_ci_step(text, uuid, integer, boolean, boolean, uuid);
--   drop table if exists public.ci_step_marks;
-- =============================================================================
set local lock_timeout = '3s';

create table if not exists public.ci_step_marks (
  key          text primary key check (char_length(key) between 1 and 80),
  -- Set for a check of a pull request: the mark goes with it.
  pr_check_id  uuid references public.pr_checks (id) on delete cascade,
  -- Who holds it: a fresh id per call.
  run          uuid,
  lease_until  timestamptz,
  -- Held by a step of a pass (a cut counts), or by the webhook or the console (it does not).
  step         boolean not null default false,
  cuts         integer not null default 0 check (cuts >= 0),
  again        boolean not null default false,
  payload      jsonb,
  updated_at   timestamptz not null default now(),
  constraint ci_step_marks_held check ((run is null) = (lease_until is null))
);

create index if not exists ci_step_marks_pr_check_idx on public.ci_step_marks (pr_check_id) where pr_check_id is not null;

comment on table public.ci_step_marks is
  'ADR 0157: which step of the ci-sync pass runs now, how often it was cut, and the parts of a large check already done. Service role only.';

alter table public.ci_step_marks enable row level security;
select public.require_second_step('public.ci_step_marks');
revoke all on table public.ci_step_marks from public, anon, authenticated;
grant select, insert, update, delete on table public.ci_step_marks to service_role;

create or replace function public.claim_ci_step(
  p_key text,
  p_run uuid,
  p_seconds integer,
  p_step boolean,
  p_force boolean default false,
  p_pr_check_id uuid default null
) returns table (claimed boolean, cuts integer, taken_over boolean, again boolean, payload jsonb)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  m public.ci_step_marks%rowtype;
  v_over boolean;
begin
  loop
    insert into public.ci_step_marks (key, pr_check_id) values (p_key, p_pr_check_id) on conflict do nothing;
    select * into m from public.ci_step_marks t where t.key = p_key for update;
    -- Its holder ended between the two statements and took the row along: once more.
    exit when found;
  end loop;

  if m.lease_until > now() then
    if p_force then
      update public.ci_step_marks t set again = true, updated_at = now() where t.key = p_key;
    end if;
    return query select false, m.cuts, false, false, null::jsonb;
    return;
  end if;

  v_over := m.lease_until is not null;
  if p_force then
    m.cuts := 0;
  elsif v_over and m.step then
    m.cuts := m.cuts + 1;
  end if;
  if p_force or m.again then
    m.payload := null;
  end if;
  update public.ci_step_marks t
     set run = p_run, lease_until = now() + make_interval(secs => p_seconds), step = p_step,
         cuts = m.cuts, again = false, payload = m.payload, updated_at = now()
   where t.key = p_key;
  return query select true, m.cuts, v_over, m.again, m.payload;
end
$$;

-- 'ended', 'again' (asked for once more while it ran: the row stays, due) or 'lost' (not the holder any more).
create or replace function public.end_ci_step(p_key text, p_run uuid, p_payload jsonb default null)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  m public.ci_step_marks%rowtype;
begin
  select * into m from public.ci_step_marks t where t.key = p_key and t.run = p_run for update;
  if not found then
    return 'lost';
  end if;
  if m.pr_check_id is not null and p_payload is null and not m.again then
    delete from public.ci_step_marks t where t.key = p_key;
    return 'ended';
  end if;
  update public.ci_step_marks t
     set run = null, lease_until = null, cuts = 0,
         payload = case when m.again then null else p_payload end, updated_at = now()
   where t.key = p_key;
  return case when m.again then 'again' else 'ended' end;
end
$$;

create or replace function public.cut_ci_step(p_run uuid)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with hit as (
    update public.ci_step_marks t
       set lease_until = now() - interval '1 second', updated_at = now()
     where t.run = p_run and t.lease_until > now()
    returning 1
  )
  select count(*)::integer from hit
$$;

revoke all on function public.claim_ci_step(text, uuid, integer, boolean, boolean, uuid) from public, anon, authenticated;
revoke all on function public.end_ci_step(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.cut_ci_step(uuid) from public, anon, authenticated;
grant execute on function public.claim_ci_step(text, uuid, integer, boolean, boolean, uuid) to service_role;
grant execute on function public.end_ci_step(text, uuid, jsonb) to service_role;
grant execute on function public.cut_ci_step(uuid) to service_role;

notify pgrst, 'reload schema';
