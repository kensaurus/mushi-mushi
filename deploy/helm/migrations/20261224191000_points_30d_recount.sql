-- =============================================================================
-- 20261224191000_points_30d_recount
--
-- end_user_points.points_30d is what a person earned in the last 30 days.
--   apply_activity_points      adds each new award to it, as to the other two totals.
--   detect_reward_anomalies    the daily run (04:00 UTC) first counts it again from the activity log,
--                              then compares it within each team. Rows of the log are kept 90 days.
--
-- velocity_anomaly is set above 5 times the team's median, when that median is 10 or more (the rule of
-- 20260517005000). It is cleared person by person, for whoever is not above 5 times the median with
-- the median counted as at least 10. So in a team that earned little, somebody with more than 50
-- points in 30 days keeps it, and nobody new gets it.
--
-- Idempotent. Applying it changes no row: the next daily run does. No function has to be deployed.
--
-- Rollback: detect_reward_anomalies from 20260517005000. apply_activity_points as above does what the
-- hosted database did before, so it stays (20260517000000 left points_30d at a person's first award).
--
-- Verification (after the next daily run), 0:
--   select count(*) from public.end_user_points p where p.points_30d <> (
--     select coalesce(sum(greatest(0, a.points_awarded)), 0) from public.end_user_activity a
--     where a.end_user_id = p.end_user_id and a.created_at >= now() - interval '30 days');
--   (people who earned or whose oldest award passed the 30 days since that run differ until the next)
-- =============================================================================
create or replace function private.apply_activity_points()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.end_user_points (end_user_id, organization_id, total_points, points_30d, points_lifetime)
  values (new.end_user_id, new.organization_id, greatest(0, new.points_awarded), greatest(0, new.points_awarded), greatest(0, new.points_awarded))
  on conflict (end_user_id) do update
  set total_points    = greatest(0, end_user_points.total_points + new.points_awarded),
      points_30d      = end_user_points.points_30d + greatest(0, new.points_awarded),
      points_lifetime = end_user_points.points_lifetime + greatest(0, new.points_awarded),
      updated_at      = now();

  -- At most every 5 minutes.
  update public.end_users
  set last_seen_at = now(), updated_at = now()
  where id = new.end_user_id
    and (last_seen_at is null or last_seen_at < now() - interval '5 minutes');

  return new;
end;
$$;

comment on function private.apply_activity_points() is
  'Adds each new activity row to the three totals in end_user_points. No total is ever below 0. points_30d is counted again every day by detect_reward_anomalies.';

create or replace function private.detect_reward_anomalies()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_team uuid;
  v_median numeric;
  v_set numeric;
  v_keep numeric;
begin
  -- An award given while this runs can be missing from the figure until the next day.
  update public.end_user_points p
  set points_30d = c.points
  from (
    select x.end_user_id, coalesce(sum(greatest(0, a.points_awarded)), 0)::integer as points
    from public.end_user_points x
    left join public.end_user_activity a
      on a.end_user_id = x.end_user_id and a.created_at >= now() - interval '30 days'
    group by x.end_user_id
  ) c
  where c.end_user_id = p.end_user_id and p.points_30d <> c.points;

  for v_team in
    select p.organization_id from public.end_user_points p where p.points_30d > 0
    union
    select eu.organization_id from public.end_users eu where 'velocity_anomaly' = any(eu.anti_fraud_flags)
  loop
    select percentile_cont(0.5) within group (order by p.points_30d) into v_median
    from public.end_user_points p
    where p.organization_id = v_team and p.points_30d > 0;

    -- Null: too little to compare, so nobody new is above it.
    v_set := case when v_median >= 10 then 5 * v_median end;
    v_keep := 5 * greatest(coalesce(v_median, 0), 10);

    update public.end_users eu
    set anti_fraud_flags = array_append(eu.anti_fraud_flags, 'velocity_anomaly'), updated_at = now()
    where eu.organization_id = v_team
      and not ('velocity_anomaly' = any(eu.anti_fraud_flags))
      and exists (select 1 from public.end_user_points p where p.end_user_id = eu.id and p.points_30d > v_set);

    update public.end_users eu
    set anti_fraud_flags = array_remove(eu.anti_fraud_flags, 'velocity_anomaly'), updated_at = now()
    where eu.organization_id = v_team
      and 'velocity_anomaly' = any(eu.anti_fraud_flags)
      and not exists (select 1 from public.end_user_points p where p.end_user_id = eu.id and p.points_30d > v_keep);
  end loop;
end;
$$;

comment on function private.detect_reward_anomalies() is
  'Daily: counts end_user_points.points_30d again from end_user_activity, then sets velocity_anomaly on people above 5 times their team''s median (10 or more) and clears it on people below 5 times that median, counted as at least 10.';

comment on column public.end_user_points.points_30d is
  'Earned in the last 30 days: counted from end_user_activity every day, plus the awards since.';

revoke all on function private.apply_activity_points() from public;
grant execute on function private.apply_activity_points() to service_role;
revoke all on function private.detect_reward_anomalies() from public;
grant execute on function private.detect_reward_anomalies() to service_role;
