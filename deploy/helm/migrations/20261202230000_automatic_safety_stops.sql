-- =============================================================================
-- Migration: 20261202230000_automatic_safety_stops
-- =============================================================================
-- ADR 0092 (automatic safety stops). APPLY ORDER: this migration first, then
-- the edge functions of the same change (api, api-ext, fix-worker,
-- fix-verifier, merge-queue, usage-alerts and every function that calls an
-- LLM). Until the functions are deployed the stops still hold: the triggers
-- below refuse new fix jobs and local-lane claims while a stop is open.
--
-- What it adds:
--   1. Per-app thresholds on project_settings, bounded by CHECKs.
--   2. safety_stops: one open stop per (app, scope). Scope is the whole app,
--      its cloud fixes, or one local lane. A stop stays open until an owner or
--      admin resets it with a reason (safety_reset).
--   3. automation_switches: a platform row (project_id null) and one row per
--      app, each pausing fixes, dispatch, merges or LLM calls.
--   4. safety_events: who tripped, reset or switched what, and why.
--   5. safety_evaluate / safety_gate / safety_check: the rules, read by every
--      path that starts or merges work.
--   6. Triggers on fix_dispatch_jobs and work_claims inserts, so no code path
--      can start work while a stop or switch says no.
--   7. agent_behaviour_daily + rollup + drift read, and a daily cron.
--   8. monthly_llm_alert_usd: a default monthly AI spend ALERT (not a cap).
--
-- Thresholds were chosen against live data (2026-10-20 .. 2026-12-02):
--   regressions  5 distinct merged fixes with a regression signal in 24 h.
--                Real incident days had 5, 7, 13, 20 and 47; normal days 0-2.
--   spend        24 h spend >= max(3 x the 7-day daily average, $5), or
--                >= $25 in 24 h whatever the average. Normal days cost
--                $0.01-0.17; the incident week (Oct 20-25) had $5.57-14.13
--                days at 3-60x the average. 13x on $1.49 stays under the floor.
--   failures     8 failed runs in a row (within 7 days) on one local lane, or
--                8 failed cloud fix jobs in a row. Normal streaks are 1-4;
--                real ones reached 8-21 (cloud) and 27-2199 (lanes).
-- No app would trip on deploy (checked read-only on 2026-12-02).
-- =============================================================================

-- ── 1. Thresholds and the default alert ──────────────────────────────────────

alter table public.project_settings
  add column if not exists safety_window_hours integer not null default 24,
  add column if not exists safety_regressions_max integer not null default 5,
  add column if not exists safety_spend_multiplier numeric(6, 2) not null default 3,
  add column if not exists safety_spend_floor_usd numeric(10, 2) not null default 5,
  add column if not exists safety_spend_ceiling_usd numeric(10, 2) not null default 25,
  add column if not exists safety_failure_streak integer not null default 8,
  add column if not exists monthly_llm_alert_usd numeric(10, 2) default 50,
  add column if not exists behaviour_drift_alert_state jsonb;

alter table public.project_settings drop constraint if exists project_settings_safety_bounds;
alter table public.project_settings add constraint project_settings_safety_bounds check (
  safety_window_hours between 6 and 168
  and safety_regressions_max between 2 and 100
  and safety_spend_multiplier between 1.5 and 50
  and safety_spend_floor_usd between 1 and 10000
  and safety_spend_ceiling_usd between 1 and 100000
  and safety_failure_streak between 3 and 100
  and (monthly_llm_alert_usd is null or monthly_llm_alert_usd between 1 and 1000000)
);

comment on column public.project_settings.safety_window_hours is
  'ADR 0092: the rolling window (hours) for the regression and spend safety stops. 6-168, default 24.';
comment on column public.project_settings.safety_regressions_max is
  'ADR 0092: merged fixes with a regression or revert signal in the window that trip the safety stop. 2-100, default 5.';
comment on column public.project_settings.safety_spend_multiplier is
  'ADR 0092: AI spend in the window above this many times the 7-day average trips the stop (never below safety_spend_floor_usd). 1.5-50, default 3.';
comment on column public.project_settings.safety_spend_floor_usd is
  'ADR 0092: a spend spike under this many dollars never trips the stop. 1-10000, default 5.';
comment on column public.project_settings.safety_spend_ceiling_usd is
  'ADR 0092: AI spend in the window at or above this trips the stop whatever the average. 1-100000, default 25.';
comment on column public.project_settings.safety_failure_streak is
  'ADR 0092: failed runs in a row (one local lane, or cloud fix jobs) that pause that lane or cloud fixes. 3-100, default 8.';
comment on column public.project_settings.monthly_llm_alert_usd is
  'ADR 0092: monthly AI spend at which the owner is alerted once a month. An alert only; monthly_llm_budget_usd is the hard cap. Default 50; null turns the alert off.';

-- ── 2-4. Tables ─────────────────────────────────────────────────────────────

create table if not exists public.safety_stops (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  scope text not null,
  cause text not null,
  message text not null,
  detail jsonb not null default '{}'::jsonb,
  tripped_at timestamptz not null default now(),
  notified_at timestamptz,
  reset_at timestamptz,
  reset_by uuid,
  reset_reason text,
  constraint safety_stops_scope check (scope in ('project', 'cloud') or scope ~ '^lane:[0-9a-f-]{36}$'),
  constraint safety_stops_cause check (cause in ('regressions', 'spend_spike', 'spend_ceiling', 'failure_streak')),
  constraint safety_stops_reset_whole check (
    (reset_at is null and reset_by is null and reset_reason is null)
    or (reset_at is not null and reset_by is not null and length(btrim(coalesce(reset_reason, ''))) >= 5)
  )
);

create unique index if not exists safety_stops_one_open on public.safety_stops (project_id, scope) where reset_at is null;
create index if not exists safety_stops_project_recent on public.safety_stops (project_id, tripped_at desc);
create index if not exists safety_stops_unnotified on public.safety_stops (tripped_at) where notified_at is null and reset_at is null;

comment on table public.safety_stops is
  'ADR 0092: automatic safety stops. An open row (reset_at null) pauses automatic work for its scope until an owner or admin resets it with a reason.';

create table if not exists public.automation_switches (
  id uuid primary key default gen_random_uuid(),
  -- null = the platform switch (every app on this install).
  project_id uuid references public.projects(id) on delete cascade,
  fix_paused boolean not null default false,
  dispatch_paused boolean not null default false,
  merge_paused boolean not null default false,
  llm_paused boolean not null default false,
  reason text,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create unique index if not exists automation_switches_one_per_scope
  on public.automation_switches ((coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid)));

comment on table public.automation_switches is
  'ADR 0092: server kill switches. project_id null is the platform row. Checked by safety_gate on every path that starts fixes, dispatches, merges or calls an LLM.';

create table if not exists public.safety_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  kind text not null check (kind in ('stop_tripped', 'stop_reset', 'switch_changed', 'settings_changed')),
  actor_id uuid,
  stop_id uuid references public.safety_stops(id) on delete set null,
  reason text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists safety_events_project_recent on public.safety_events (project_id, created_at desc);

comment on table public.safety_events is
  'ADR 0092: history of safety stops and kill switches (platform rows have project_id null). Project rows are also written to audit_logs.';

-- Service role only: the API serves these to owners and admins.
alter table public.safety_stops enable row level security;
alter table public.automation_switches enable row level security;
alter table public.safety_events enable row level security;
revoke all on public.safety_stops, public.automation_switches, public.safety_events from anon, authenticated;

-- ── 5. Rules ────────────────────────────────────────────────────────────────

-- A project-scoped audit row; actor 0000… is "system" (the convention of every system row).
create or replace function public.safety_audit(
  p_project uuid, p_actor uuid, p_action text, p_resource text, p_resource_id text, p_meta jsonb
) returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata)
  values (
    p_project,
    coalesce(p_actor, '00000000-0000-0000-0000-000000000000'::uuid),
    case when p_actor is null then 'system' else 'user' end,
    p_action, p_resource, p_resource_id, p_meta
  );
$$;

-- Opens the stops the current numbers call for and returns the ones it
-- opened now. A scope that already has an open stop is not re-checked.
-- Every window starts no earlier than the scope's last reset, so a reset is
-- never undone by the same events.
create or replace function public.safety_evaluate(p_project uuid, p_now timestamptz default now())
returns setof public.safety_stops
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_wh integer := 24;
  v_reg_max integer := 5;
  v_mult numeric := 3;
  v_floor numeric := 5;
  v_ceiling numeric := 25;
  v_streak integer := 8;
  v_since timestamptz;
  v_reset timestamptz;
  v_n integer;
  v_spend numeric;
  v_base numeric;
  v_cause text;
  v_msg text;
  v_detail jsonb;
  v_row public.safety_stops;
  v_lane record;
  v_window text;
begin
  select coalesce(ps.safety_window_hours, 24), coalesce(ps.safety_regressions_max, 5),
         coalesce(ps.safety_spend_multiplier, 3), coalesce(ps.safety_spend_floor_usd, 5),
         coalesce(ps.safety_spend_ceiling_usd, 25), coalesce(ps.safety_failure_streak, 8)
    into v_wh, v_reg_max, v_mult, v_floor, v_ceiling, v_streak
    from public.project_settings ps where ps.project_id = p_project;
  -- No settings row: the defaults above.
  v_wh := coalesce(v_wh, 24); v_reg_max := coalesce(v_reg_max, 5); v_mult := coalesce(v_mult, 3);
  v_floor := coalesce(v_floor, 5); v_ceiling := coalesce(v_ceiling, 25); v_streak := coalesce(v_streak, 8);
  v_window := case when v_wh = 24 then 'the last 24 hours' else 'the last ' || v_wh || ' hours' end;

  -- Whole app: regressions, then spend.
  if not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'project' and s.reset_at is null) then
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'project';
    v_since := greatest(p_now - make_interval(hours => v_wh), coalesce(v_reset, '-infinity'::timestamptz));
    v_cause := null;

    select count(distinct r.fix_attempt_id) into v_n
      from public.fix_regressions r
     where r.project_id = p_project and r.created_at > v_since and r.created_at <= p_now;
    if v_n >= v_reg_max then
      v_cause := 'regressions';
      v_msg := v_n || ' merged fixes broke something in ' || v_window ||
        ' (CI failed after the merge, or the bug came back), so Mushi paused automatic fixes, merges and local lanes for this app.';
      v_detail := jsonb_build_object('regressions', v_n, 'threshold', v_reg_max, 'window_hours', v_wh, 'since', v_since);
    else
      select coalesce(sum(i.cost_usd), 0) into v_spend
        from public.llm_invocations i
       where i.project_id = p_project and i.cost_usd is not null and i.created_at > v_since and i.created_at <= p_now;
      -- The 7 days before the window, scaled to the window's length. Resets do not move the baseline.
      select coalesce(sum(i.cost_usd), 0) / 7.0 * v_wh / 24.0 into v_base
        from public.llm_invocations i
       where i.project_id = p_project and i.cost_usd is not null
         and i.created_at > p_now - make_interval(hours => v_wh) - interval '7 days'
         and i.created_at <= p_now - make_interval(hours => v_wh);
      if v_spend >= v_ceiling then
        v_cause := 'spend_ceiling';
        v_msg := 'This app spent $' || to_char(v_spend, 'FM999999990.00') || ' on AI in ' || v_window ||
          ', over its $' || to_char(v_ceiling, 'FM999999990.00') || ' safety ceiling, so Mushi paused automatic fixes, merges and local lanes for this app.';
      elsif v_spend >= greatest(v_mult * v_base, v_floor) then
        v_cause := 'spend_spike';
        v_msg := 'This app spent $' || to_char(v_spend, 'FM999999990.00') || ' on AI in ' || v_window ||
          ', more than ' || rtrim(to_char(v_mult, 'FM9990.99'), '.') || ' times its usual $' || to_char(v_base, 'FM999999990.00') ||
          ', so Mushi paused automatic fixes, merges and local lanes for this app.';
      end if;
      if v_cause is not null then
        v_detail := jsonb_build_object('spend_usd', round(v_spend, 4), 'baseline_usd', round(v_base, 4), 'multiplier', v_mult,
          'floor_usd', v_floor, 'ceiling_usd', v_ceiling, 'window_hours', v_wh, 'since', v_since);
      end if;
    end if;

    if v_cause is not null then
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'project', v_cause, v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'project', 'cause', v_cause));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'project', 'cause', v_cause, 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end if;

  -- Cloud fixes: failed fix jobs in a row (7 days, after the last reset).
  if not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'cloud' and s.reset_at is null) then
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'cloud';
    v_since := greatest(p_now - interval '7 days', coalesce(v_reset, '-infinity'::timestamptz));
    select count(*) filter (where j.status = 'failed') into v_n
      from (
        select fj.status from public.fix_dispatch_jobs fj
         where fj.project_id = p_project and fj.status in ('failed', 'completed', 'completed_no_pr')
           and fj.created_at > v_since and fj.created_at <= p_now
         order by fj.created_at desc
         limit v_streak
      ) j;
    if v_n >= v_streak then
      v_msg := 'Cloud fixes failed ' || v_n || ' times in a row, so Mushi paused cloud fixes for this app.';
      v_detail := jsonb_build_object('failures', v_n, 'threshold', v_streak, 'since', v_since);
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'cloud', 'failure_streak', v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'cloud', 'cause', 'failure_streak'));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'cloud', 'cause', 'failure_streak', 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end if;

  -- Local lanes: failed runs in a row per lane. Skipped, gone and stopped runs say nothing about the agent.
  for v_lane in
    select l.id, l.name from public.work_lanes l
     where l.project_id = p_project
       and not exists (select 1 from public.safety_stops s where s.project_id = p_project and s.scope = 'lane:' || l.id and s.reset_at is null)
  loop
    select max(s.reset_at) into v_reset from public.safety_stops s where s.project_id = p_project and s.scope = 'lane:' || v_lane.id;
    v_since := greatest(p_now - interval '7 days', coalesce(v_reset, '-infinity'::timestamptz));
    select count(*) filter (where c.outcome in ('failed', 'timeout', 'lease_expired')) into v_n
      from (
        select wc.outcome from public.work_claims wc
         where wc.lane_id = v_lane.id and wc.finished_at is not null
           and coalesce(wc.kind, 'fix') not in ('capture', 'fresh_eyes')
           and coalesce(wc.outcome, '') not in ('skipped', 'gone', 'stopped', '')
           and wc.claimed_at > v_since and wc.claimed_at <= p_now
         order by wc.claimed_at desc
         limit v_streak
      ) c;
    if v_n >= v_streak then
      v_msg := 'Local lane "' || coalesce(v_lane.name, 'lane') || '" failed ' || v_n || ' times in a row, so Mushi paused that lane.';
      v_detail := jsonb_build_object('failures', v_n, 'threshold', v_streak, 'lane_id', v_lane.id, 'lane_name', v_lane.name, 'since', v_since);
      insert into public.safety_stops (project_id, scope, cause, message, detail, tripped_at)
      values (p_project, 'lane:' || v_lane.id, 'failure_streak', v_msg, v_detail, p_now)
      on conflict (project_id, scope) where reset_at is null do nothing
      returning * into v_row;
      if v_row.id is not null then
        insert into public.safety_events (project_id, kind, stop_id, reason, detail)
        values (p_project, 'stop_tripped', v_row.id, v_msg, v_detail || jsonb_build_object('scope', 'lane:' || v_lane.id, 'cause', 'failure_streak'));
        perform public.safety_audit(p_project, null, 'safety_stop.tripped', 'safety_stop', v_row.id::text,
          jsonb_build_object('scope', 'lane:' || v_lane.id, 'cause', 'failure_streak', 'detail', v_detail));
        return next v_row;
      end if;
      v_row := null;
    end if;
  end loop;
  return;
end;
$$;

-- Whether `p_action` may run now for this app (and lane). Reads only; never trips.
--   dispatch    queue a fix job (any caller)          switches: dispatch; stops: project, cloud
--   fix         a cloud agent starts a queued fix     switches: fix;      stops: project, cloud
--   lane        a local lane takes work               switches: fix;      stops: project, lane:<id>
--   merge_auto  Mushi, a key or an MCP client merges  switches: merge;    stops: project
--   merge       a person merges in the console        switches: merge only
--   llm         any LLM generation call               switches: llm only
create or replace function public.safety_gate(p_project uuid, p_action text, p_lane uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_sw record;
  v_stop record;
  v_what text;
begin
  if p_action not in ('dispatch', 'fix', 'lane', 'merge', 'merge_auto', 'llm') then
    raise exception 'safety_gate: unknown action %', p_action using errcode = '22023';
  end if;
  v_what := case p_action
    when 'dispatch' then 'New fixes are'
    when 'fix' then 'Fixes are'
    when 'lane' then 'Local lanes are'
    when 'llm' then 'AI calls are'
    else 'Merges are' end;

  for v_sw in
    select a.project_id, a.reason from public.automation_switches a
     where (a.project_id is null or a.project_id = p_project)
       and case p_action
             when 'dispatch' then a.dispatch_paused
             when 'fix' then a.fix_paused
             when 'lane' then a.fix_paused
             when 'llm' then a.llm_paused
             else a.merge_paused end
     order by (a.project_id is null) desc
     limit 1
  loop
    if v_sw.project_id is null then
      return jsonb_build_object('allowed', false, 'code', 'PLATFORM_PAUSED',
        'reason', v_what || ' paused for every app by the Mushi operator' ||
          coalesce(': ' || nullif(btrim(v_sw.reason), ''), '') || '. They resume when the operator turns the switch back on.');
    end if;
    return jsonb_build_object('allowed', false, 'code', 'PROJECT_PAUSED',
      'reason', v_what || ' paused for this app' || coalesce(': ' || nullif(btrim(v_sw.reason), ''), '') ||
        '. An owner or admin can turn them back on in Health > Safety stops.');
  end loop;

  if p_action in ('merge', 'llm') then
    return jsonb_build_object('allowed', true);
  end if;

  select s.id, s.scope, s.message into v_stop
    from public.safety_stops s
   where s.project_id = p_project and s.reset_at is null
     and (
       s.scope = 'project'
       or (s.scope = 'cloud' and p_action in ('dispatch', 'fix'))
       or (p_action = 'lane' and p_lane is not null and s.scope = 'lane:' || p_lane)
     )
   order by (s.scope = 'project') desc, s.tripped_at
   limit 1;
  if found then
    return jsonb_build_object('allowed', false, 'code', 'SAFETY_STOP', 'stop_id', v_stop.id, 'scope', v_stop.scope,
      'reason', v_stop.message || ' An owner or admin can reset it in Health > Safety stops.');
  end if;
  return jsonb_build_object('allowed', true);
end;
$$;

-- Evaluate, then gate: one round trip for the paths that start or merge work.
-- `tripped` lists the stops opened by this call (the caller notifies).
create or replace function public.safety_check(p_project uuid, p_action text, p_lane uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tripped jsonb;
begin
  if p_action in ('dispatch', 'fix', 'lane', 'merge_auto') then
    select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'scope', t.scope, 'cause', t.cause, 'message', t.message)), '[]'::jsonb)
      into v_tripped
      from public.safety_evaluate(p_project) t;
  else
    v_tripped := '[]'::jsonb;
  end if;
  return public.safety_gate(p_project, p_action, p_lane) || jsonb_build_object('tripped', v_tripped);
end;
$$;

-- An owner or admin turns a stop off (the API checks the role and the session).
create or replace function public.safety_reset(p_stop uuid, p_actor uuid, p_reason text)
returns public.safety_stops
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.safety_stops;
begin
  if p_actor is null then
    raise exception 'safety_reset: a person must reset a safety stop' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'safety_reset: say why it is safe to resume (at least 5 characters)' using errcode = '22023';
  end if;
  update public.safety_stops
     set reset_at = now(), reset_by = p_actor, reset_reason = left(btrim(p_reason), 500)
   where id = p_stop and reset_at is null
  returning * into v_row;
  if v_row.id is null then
    raise exception 'safety_reset: no open safety stop %', p_stop using errcode = 'P0002';
  end if;
  insert into public.safety_events (project_id, kind, actor_id, stop_id, reason, detail)
  values (v_row.project_id, 'stop_reset', p_actor, v_row.id, v_row.reset_reason,
          jsonb_build_object('scope', v_row.scope, 'cause', v_row.cause, 'tripped_at', v_row.tripped_at));
  perform public.safety_audit(v_row.project_id, p_actor, 'safety_stop.reset', 'safety_stop', v_row.id::text,
    jsonb_build_object('scope', v_row.scope, 'cause', v_row.cause, 'reason', v_row.reset_reason));
  return v_row;
end;
$$;

-- Set a kill switch row (platform when p_project is null). The API checks who may.
create or replace function public.safety_set_switches(
  p_project uuid, p_actor uuid, p_fix boolean, p_dispatch boolean, p_merge boolean, p_llm boolean, p_reason text
) returns public.automation_switches
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.automation_switches;
  v_row public.automation_switches;
begin
  if p_actor is null then
    raise exception 'safety_set_switches: a person must change a switch' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'safety_set_switches: say why (at least 5 characters)' using errcode = '22023';
  end if;
  select * into v_old from public.automation_switches a
   where coalesce(a.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_project, '00000000-0000-0000-0000-000000000000'::uuid);
  insert into public.automation_switches (project_id, fix_paused, dispatch_paused, merge_paused, llm_paused, reason, updated_by, updated_at)
  values (p_project, coalesce(p_fix, false), coalesce(p_dispatch, false), coalesce(p_merge, false), coalesce(p_llm, false),
          left(btrim(p_reason), 500), p_actor, now())
  on conflict ((coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update
     set fix_paused = excluded.fix_paused, dispatch_paused = excluded.dispatch_paused,
         merge_paused = excluded.merge_paused, llm_paused = excluded.llm_paused,
         reason = excluded.reason, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  returning * into v_row;
  insert into public.safety_events (project_id, kind, actor_id, reason, detail)
  values (p_project, 'switch_changed', p_actor, v_row.reason, jsonb_build_object(
    'scope', case when p_project is null then 'platform' else 'project' end,
    'before', jsonb_build_object('fix', coalesce(v_old.fix_paused, false), 'dispatch', coalesce(v_old.dispatch_paused, false),
                                 'merge', coalesce(v_old.merge_paused, false), 'llm', coalesce(v_old.llm_paused, false)),
    'after', jsonb_build_object('fix', v_row.fix_paused, 'dispatch', v_row.dispatch_paused, 'merge', v_row.merge_paused, 'llm', v_row.llm_paused)));
  if p_project is not null then
    perform public.safety_audit(p_project, p_actor, 'safety_switch.changed', 'automation_switches', v_row.id::text,
      jsonb_build_object('fix', v_row.fix_paused, 'dispatch', v_row.dispatch_paused, 'merge', v_row.merge_paused,
                         'llm', v_row.llm_paused, 'reason', v_row.reason));
  end if;
  return v_row;
end;
$$;

-- ── 6. Enforcement in the database ──────────────────────────────────────────

create or replace function public.safety_guard_dispatch_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb;
begin
  v := public.safety_gate(new.project_id, 'dispatch', null);
  if not coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'safety_stop: %', v ->> 'reason' using errcode = 'P0001', hint = coalesce(v ->> 'code', 'SAFETY_STOP');
  end if;
  return new;
end;
$$;

drop trigger if exists safety_guard_dispatch_insert on public.fix_dispatch_jobs;
create trigger safety_guard_dispatch_insert
  before insert on public.fix_dispatch_jobs
  for each row execute function public.safety_guard_dispatch_insert();

create or replace function public.safety_guard_claim_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb;
begin
  -- Screens captures and first-time user tests change no code.
  if coalesce(new.kind, 'fix') in ('capture', 'fresh_eyes') then
    return new;
  end if;
  v := public.safety_gate(new.project_id, 'lane', new.lane_id);
  if not coalesce((v ->> 'allowed')::boolean, false) then
    raise exception 'safety_stop: %', v ->> 'reason' using errcode = 'P0001', hint = coalesce(v ->> 'code', 'SAFETY_STOP');
  end if;
  return new;
end;
$$;

drop trigger if exists safety_guard_claim_insert on public.work_claims;
create trigger safety_guard_claim_insert
  before insert on public.work_claims
  for each row execute function public.safety_guard_claim_insert();

-- ── 7. Behaviour drift ──────────────────────────────────────────────────────

create table if not exists public.agent_behaviour_daily (
  project_id uuid not null references public.projects(id) on delete cascade,
  day date not null,
  reviews integer not null default 0,
  reviews_merge integer not null default 0,
  reviews_hold integer not null default 0,
  merged integer not null default 0,
  reverted integer not null default 0,
  fix_runs integer not null default 0,
  fix_runs_failed integer not null default 0,
  longest_failure_streak integer not null default 0,
  fix_cost_usd numeric(12, 4) not null default 0,
  computed_at timestamptz not null default now(),
  primary key (project_id, day)
);

alter table public.agent_behaviour_daily enable row level security;
revoke all on public.agent_behaviour_daily from anon, authenticated;

comment on table public.agent_behaviour_daily is
  'ADR 0092: one row per app per UTC day: AI review verdicts (merge / hold), merged and reverted fixes, fix runs and failures, the longest failure streak on one lane, and the AI cost of fixing.';

-- Functions whose LLM cost is the cost of fixing (writing, reviewing, verifying, following up).
create or replace function public.agent_fix_cost_functions()
returns text[]
language sql
immutable
as $$ select array['fix-worker', 'agent-pr-review', 'fix-verifier', 'review-followup', 'merge-queue', 'spend-down-worker', 'ci-cost-fix-worker']::text[] $$;

create or replace function public.rollup_agent_behaviour(p_day date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_from timestamptz := p_day::timestamp at time zone 'utc';
  v_to timestamptz := (p_day + 1)::timestamp at time zone 'utc';
  v_n integer;
begin
  with
  rv as (
    select project_id, count(*) n, count(*) filter (where verdict = 'merge') m, count(*) filter (where verdict = 'hold') h
      from public.fix_reviews where status = 'completed' and completed_at >= v_from and completed_at < v_to group by 1),
  mg as (select project_id, count(*) n from public.fix_attempts where merged_at >= v_from and merged_at < v_to group by 1),
  rg as (select project_id, count(distinct fix_attempt_id) n from public.fix_regressions where created_at >= v_from and created_at < v_to group by 1),
  runs as (
    select project_id, lane_id, claimed_at, outcome in ('failed', 'timeout', 'lease_expired') bad
      from public.work_claims
     where finished_at is not null and claimed_at >= v_from and claimed_at < v_to
       and coalesce(kind, 'fix') not in ('capture', 'fresh_eyes')
       and coalesce(outcome, '') not in ('skipped', 'gone', 'stopped', '')
    union all
    select project_id, null::uuid, created_at, status = 'failed'
      from public.fix_dispatch_jobs
     where created_at >= v_from and created_at < v_to and status in ('failed', 'completed', 'completed_no_pr')),
  grp as (
    select project_id, lane_id, bad,
           sum(case when bad then 0 else 1 end) over (partition by project_id, lane_id order by claimed_at) g
      from runs),
  streaks as (
    select project_id, max(n) longest from (
      select project_id, lane_id, g, count(*) filter (where bad) n from grp group by 1, 2, 3) s group by 1),
  fr as (select project_id, count(*) n, count(*) filter (where bad) f from runs group by 1),
  cost as (
    select project_id, sum(cost_usd) usd from public.llm_invocations
     where created_at >= v_from and created_at < v_to and cost_usd is not null
       and function_name = any (public.agent_fix_cost_functions())
     group by 1),
  ids as (
    select project_id from rv union select project_id from mg union select project_id from rg
    union select project_id from fr union select project_id from cost)
  insert into public.agent_behaviour_daily as d
    (project_id, day, reviews, reviews_merge, reviews_hold, merged, reverted, fix_runs, fix_runs_failed, longest_failure_streak, fix_cost_usd, computed_at)
  select i.project_id, p_day, coalesce(rv.n, 0), coalesce(rv.m, 0), coalesce(rv.h, 0), coalesce(mg.n, 0), coalesce(rg.n, 0),
         coalesce(fr.n, 0), coalesce(fr.f, 0), coalesce(streaks.longest, 0), coalesce(cost.usd, 0), now()
    from ids i
    join public.projects p on p.id = i.project_id
    left join rv on rv.project_id = i.project_id
    left join mg on mg.project_id = i.project_id
    left join rg on rg.project_id = i.project_id
    left join fr on fr.project_id = i.project_id
    left join streaks on streaks.project_id = i.project_id
    left join cost on cost.project_id = i.project_id
  on conflict (project_id, day) do update set
    reviews = excluded.reviews, reviews_merge = excluded.reviews_merge, reviews_hold = excluded.reviews_hold,
    merged = excluded.merged, reverted = excluded.reverted, fix_runs = excluded.fix_runs,
    fix_runs_failed = excluded.fix_runs_failed, longest_failure_streak = excluded.longest_failure_streak,
    fix_cost_usd = excluded.fix_cost_usd, computed_at = excluded.computed_at;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- The last 7 days against the 28 before them, ending on p_day (inclusive).
-- A signal is raised only with enough volume to mean something.
create or replace function public.agent_behaviour_drift(p_project uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  b record;
  v_streak integer;
  v_signals jsonb := '[]'::jsonb;
  acc_r numeric; acc_b numeric; hold_r numeric; hold_b numeric; rev_r numeric; rev_b numeric; cpf_r numeric; cpf_b numeric;
begin
  select coalesce(sum(reviews), 0) reviews, coalesce(sum(reviews_merge), 0) rm, coalesce(sum(reviews_hold), 0) rh,
         coalesce(sum(merged), 0) merged, coalesce(sum(reverted), 0) reverted, coalesce(sum(fix_runs), 0) runs,
         coalesce(sum(fix_runs_failed), 0) failed, coalesce(max(longest_failure_streak), 0) streak, coalesce(sum(fix_cost_usd), 0) cost
    into r from public.agent_behaviour_daily where project_id = p_project and day > p_day - 7 and day <= p_day;
  select coalesce(sum(reviews), 0) reviews, coalesce(sum(reviews_merge), 0) rm, coalesce(sum(reviews_hold), 0) rh,
         coalesce(sum(merged), 0) merged, coalesce(sum(reverted), 0) reverted, coalesce(sum(fix_runs), 0) runs,
         coalesce(sum(fix_runs_failed), 0) failed, coalesce(max(longest_failure_streak), 0) streak, coalesce(sum(fix_cost_usd), 0) cost
    into b from public.agent_behaviour_daily where project_id = p_project and day > p_day - 35 and day <= p_day - 7;
  select coalesce(ps.safety_failure_streak, 8) into v_streak from public.project_settings ps where ps.project_id = p_project;
  v_streak := coalesce(v_streak, 8);

  acc_r := case when r.reviews > 0 then r.rm::numeric / r.reviews end;
  acc_b := case when b.reviews > 0 then b.rm::numeric / b.reviews end;
  hold_r := case when r.reviews > 0 then r.rh::numeric / r.reviews end;
  hold_b := case when b.reviews > 0 then b.rh::numeric / b.reviews end;
  rev_r := case when r.merged > 0 then r.reverted::numeric / r.merged end;
  rev_b := case when b.merged > 0 then b.reverted::numeric / b.merged end;
  cpf_r := case when r.merged > 0 then r.cost / r.merged end;
  cpf_b := case when b.merged > 0 then b.cost / b.merged end;

  if r.reviews >= 10 and b.reviews >= 20 and acc_r <= acc_b - 0.20 then
    v_signals := v_signals || jsonb_build_object('id', 'acceptance_drop', 'now', round(acc_r, 3), 'before', round(acc_b, 3));
  end if;
  if r.reviews >= 10 and b.reviews >= 20 and hold_r >= hold_b + 0.20 then
    v_signals := v_signals || jsonb_build_object('id', 'hold_rise', 'now', round(hold_r, 3), 'before', round(hold_b, 3));
  end if;
  if r.merged >= 5 and rev_r >= 0.25 and rev_r >= coalesce(rev_b, 0) + 0.15 then
    v_signals := v_signals || jsonb_build_object('id', 'revert_rise', 'now', round(rev_r, 3), 'before', round(coalesce(rev_b, 0), 3));
  end if;
  if r.merged >= 3 and b.merged >= 5 and cpf_r >= 0.5 and cpf_r >= 2 * cpf_b then
    v_signals := v_signals || jsonb_build_object('id', 'cost_per_fix_rise', 'now', round(cpf_r, 4), 'before', round(cpf_b, 4));
  end if;
  if r.streak >= v_streak then
    v_signals := v_signals || jsonb_build_object('id', 'failure_streak', 'now', r.streak, 'threshold', v_streak);
  end if;

  return jsonb_build_object(
    'day', p_day,
    'recent', jsonb_build_object('reviews', r.reviews, 'acceptance', round(acc_r, 3), 'hold', round(hold_r, 3), 'merged', r.merged,
      'reverted', r.reverted, 'revert_rate', round(rev_r, 3), 'cost_usd', round(r.cost, 4), 'cost_per_fix', round(cpf_r, 4),
      'runs', r.runs, 'failed', r.failed, 'longest_streak', r.streak),
    'baseline', jsonb_build_object('reviews', b.reviews, 'acceptance', round(acc_b, 3), 'hold', round(hold_b, 3), 'merged', b.merged,
      'reverted', b.reverted, 'revert_rate', round(rev_b, 3), 'cost_usd', round(b.cost, 4), 'cost_per_fix', round(cpf_b, 4),
      'runs', b.runs, 'failed', b.failed, 'longest_streak', b.streak),
    'signals', v_signals);
end;
$$;

-- ── Grants: service role only ───────────────────────────────────────────────

revoke all on function public.safety_audit(uuid, uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.safety_evaluate(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.safety_gate(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.safety_check(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.safety_reset(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.safety_guard_dispatch_insert() from public, anon, authenticated;
revoke all on function public.safety_guard_claim_insert() from public, anon, authenticated;
revoke all on function public.rollup_agent_behaviour(date) from public, anon, authenticated;
revoke all on function public.agent_behaviour_drift(uuid, date) from public, anon, authenticated;
grant execute on function public.safety_evaluate(uuid, timestamptz) to service_role;
grant execute on function public.safety_gate(uuid, text, uuid) to service_role;
grant execute on function public.safety_check(uuid, text, uuid) to service_role;
grant execute on function public.safety_reset(uuid, uuid, text) to service_role;
grant execute on function public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text) to service_role;
grant execute on function public.rollup_agent_behaviour(date) to service_role;
grant execute on function public.agent_behaviour_drift(uuid, date) to service_role;

-- ── Backfill 35 days of behaviour, then roll up daily ───────────────────────

select public.rollup_agent_behaviour(d::date)
  from generate_series((now() at time zone 'utc')::date - 35, (now() at time zone 'utc')::date - 1, interval '1 day') d;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    raise notice 'pg_cron not installed; skipping mushi-agent-behaviour-daily';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'mushi-agent-behaviour-daily';
  -- Yesterday, final, at 00:35 UTC: before the hourly usage-alerts sweep reads it.
  perform cron.schedule(
    'mushi-agent-behaviour-daily',
    '35 0 * * *',
    $cmd$select public.rollup_agent_behaviour((now() at time zone 'utc')::date - 1);$cmd$
  );
end;
$$;
