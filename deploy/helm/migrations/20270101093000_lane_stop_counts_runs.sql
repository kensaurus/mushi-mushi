-- A local lane's safety stop counts runs, not bugs (2027-01-01).
--
-- safety_evaluate counted the lane's last 8 claims. A run that fixes five bugs together holds five
-- claims, all with the run's outcome, so two failed runs read as ten failures and paused the lane
-- ("failed 8 times in a row"). Now a run counts once: the claims folded into another one
-- (work_claims.combined_into) are left out. Same idea as 20261216100000 (a merge counts once).
--
-- Replaces the function body only (the live one, from 20261226100100); same signature, owner,
-- SECURITY DEFINER and search_path. Opens and closes no stop: only a person resets one (ADR 0092).
-- Rollback: re-apply safety_evaluate from 20261226100100_upkeep_is_no_fixed_bug.sql.

CREATE OR REPLACE FUNCTION public.safety_evaluate(p_project uuid, p_now timestamp with time zone DEFAULT now())
 RETURNS SETOF safety_stops
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

    -- One merge counts once: a combined PR that shipped five fixes and then broke is one bad merge,
    -- not five (glot.it 2026-12-07: PR #1710 carried five fixes and tripped the stop on its own).
    select count(distinct coalesce(r.merge_sha, r.fix_attempt_id::text)) into v_n
      from public.fix_regressions r
     where r.project_id = p_project and r.created_at > v_since and r.created_at <= p_now;
    if v_n >= v_reg_max then
      v_cause := 'regressions';
      v_msg := v_n || ' merges of fixes broke something in ' || v_window ||
        ' (CI failed after the merge, or the bug came back), so Mushi Mushi paused automatic fixes, merges and local lanes for this app.';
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
           and coalesce(wc.kind, 'fix') not in ('capture', 'fresh_eyes', 'upkeep')
           -- A run that fixes several bugs together claims each one; only its lead claim counts.
           and wc.combined_into is null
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
$function$;
