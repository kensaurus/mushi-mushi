-- =============================================================================
-- 20261224190000_reporter_score_formula
--
-- A reporter's score starts at 1. It is now (confirmed + 1) / (confirmed + dismissed + 1), 0.1 at
-- the least: it stays 1 while nothing was dismissed, falls with each dismissal and rises with each
-- confirmation. That one expression in award_report_points_once changes, nothing else in it.
-- Same formula as computeReputation in reputation.ts: apply together with the functions.
--
-- Needs 20261224180000_report_point_awards. Idempotent. Stored scores stay as they are: each one is
-- worked out anew, from the stored counts, at that reporter's next confirmed or dismissed report.
--
-- Rollback: award_report_points_once from 20261224180000.
--
-- Verification (after apply):
--   select prosrc like '%v_confirmed + 1)::double precision%' from pg_proc where proname = 'award_report_points_once';  -- true
-- =============================================================================
create or replace function public.award_report_points_once(
  p_project_id uuid,
  p_report_id uuid,
  p_action text,
  p_base integer,
  p_use_reputation boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token text;
  v_first uuid := p_report_id;
  v_parent uuid;
  v_score double precision;
  v_points integer;
  v_confirmed integer := case when p_action = 'confirmed' then 1 else 0 end;
  v_dismissed integer := case when p_action = 'dismissed' then 1 else 0 end;
begin
  if p_action is null or p_action not in ('confirmed', 'fixed', 'dismissed') then
    raise exception 'award_report_points_once: unknown action' using errcode = '22023';
  end if;
  if p_base is null then
    raise exception 'award_report_points_once: no points given' using errcode = '22023';
  end if;

  select r.reporter_token_hash into v_token
  from public.reports r
  where r.id = p_report_id and r.project_id = p_project_id;
  if not found then
    return jsonb_build_object('awarded', false, 'points', 0, 'reason', 'no_report');
  end if;
  if v_token is null then
    return jsonb_build_object('awarded', false, 'points', 0, 'reason', 'no_reporter');
  end if;

  -- Back to the report the reporter first sent. The limit only stops a loop in broken data.
  for i in 1..1000 loop
    select p.id into v_parent
    from public.reports r
    join public.reports p on p.id = r.parent_report_id
    where r.id = v_first
      and r.custom_metadata ->> 'reopened_from' = p.id::text
      and p.project_id = p_project_id
      and p.reporter_token_hash = v_token;
    exit when not found;
    v_first := v_parent;
  end loop;

  -- The report before the points row, the order an erasure takes them in (erase_subject_unchecked).
  -- Without this the foreign key below would lock the report last, and the two could wait for each other.
  perform 1 from public.reports r where r.id = v_first for key share;
  if not found then
    return jsonb_build_object('awarded', false, 'points', 0, 'reason', 'no_report');
  end if;

  -- These three awards of one reporter wait for each other here. The points for sending a report
  -- (awardPoints in reputation.ts) read and write the row without this lock.
  insert into public.reporter_reputation (project_id, reporter_token_hash)
  values (p_project_id, v_token)
  on conflict (project_id, reporter_token_hash) do nothing;

  select rr.reputation_score into v_score
  from public.reporter_reputation rr
  where rr.project_id = p_project_id and rr.reporter_token_hash = v_token
  for update;

  -- floor(x + 0.5) rounds as Math.round does in reputation.ts.
  v_points := floor(p_base * (case when coalesce(p_use_reputation, false) then v_score else 1 end) + 0.5)::integer;

  insert into public.report_point_awards (report_id, action, points)
  values (v_first, p_action, v_points)
  on conflict (report_id, action) do nothing;
  if not found then
    return jsonb_build_object('awarded', false, 'points', 0, 'reason', 'already_awarded');
  end if;

  update public.reporter_reputation rr
  set total_points = rr.total_points + v_points,
      confirmed_bugs = rr.confirmed_bugs + v_confirmed,
      dismissed_reports = rr.dismissed_reports + v_dismissed,
      -- computeReputation in reputation.ts: (confirmed + 1) / (confirmed + dismissed + 1), 0.1 to 2.
      reputation_score = case when p_action = 'fixed' then rr.reputation_score else least(2.0, greatest(0.1,
        (rr.confirmed_bugs + v_confirmed + 1)::double precision
          / (rr.confirmed_bugs + v_confirmed + rr.dismissed_reports + v_dismissed + 1))) end
  where rr.project_id = p_project_id and rr.reporter_token_hash = v_token;

  return jsonb_build_object('awarded', true, 'points', v_points);
end;
$$;

revoke all on function public.award_report_points_once(uuid, uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.award_report_points_once(uuid, uuid, text, integer, boolean) to service_role;
