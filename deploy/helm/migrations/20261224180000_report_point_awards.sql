-- =============================================================================
-- 20261224180000_report_point_awards
--
-- A report gives its reporter the points of "confirmed", of a fix and of a dismissal once each,
-- whichever path gives them first, however often the report is reopened or its fix is started again.
-- ADDITIVE and idempotent: apply BEFORE deploying the functions that call it (`api` and every
-- function that changes a report's status). Until it is applied those award nothing and log it.
--
--   report_point_awards        one row per report and action: the memory. No personal data.
--   award_report_points_once   writes that row and the reporter's points in ONE transaction. Two
--                              paths at the same moment: the second one waits, then finds the row.
--                              An award that fails leaves no row, so the next one can still pay.
--
-- A reporter who answers "not fixed" gets a new report that points at the first one
-- (mushi_apply_reporter_feedback). It is the same bug, so the memory is kept on the first report.
-- A report closed as a duplicate also has a parent, but it is somebody's own report: own memory.
--
-- Points given before this migration are not known here and nothing is filled in or taken back: a
-- report that was paid before can be paid one more time.
--
-- mushi_apply_reporter_feedback: `reopened_at` on the first report is now the time of THIS
-- reopening; it kept the time of the first one. And the new report keeps a "no" to rewards that came
-- with the first one (custom_metadata.rewardsAnswer, read by rewards-consent.ts), so it earns nothing
-- either. Nothing else in the function changes.
--
-- Rollback (functions first, then):
--   drop function if exists public.award_report_points_once(uuid, uuid, text, integer, boolean);
--   drop table if exists public.report_point_awards;
--   and mushi_apply_reporter_feedback from 20260613124449.
--
-- Verification (after apply):
--   select proname, proacl from pg_proc where proname in ('award_report_points_once', 'mushi_apply_reporter_feedback');
--   select has_table_privilege('authenticated', 'public.report_point_awards', 'select');  -- false
-- =============================================================================
-- The foreign key locks `reports` against writes for a moment: fail and try again, don't queue.
set lock_timeout = '3s';

create table if not exists public.report_point_awards (
  report_id   uuid not null references public.reports (id) on delete cascade,
  action      text not null check (action in ('confirmed', 'fixed', 'dismissed')),
  -- What was added to the reporter's points; 0 or less is possible and counts as given.
  points      integer not null,
  awarded_at  timestamptz not null default now(),
  primary key (report_id, action)
);

comment on table public.report_point_awards is
  'Which of the three one-time awards (confirmed, fixed, dismissed) a report has given its reporter. Written only by award_report_points_once. Service role only.';

alter table public.report_point_awards enable row level security;
select public.require_second_step('public.report_point_awards');

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'report_point_awards' and policyname = 'report_point_awards_service') then
    create policy report_point_awards_service on public.report_point_awards for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.report_point_awards from public, anon, authenticated;
grant select, insert on table public.report_point_awards to service_role;

-- `p_base` and `p_use_reputation` come from the project's reward rule, else the built-in table
-- (reputation.ts). The reporter is the one on the report's row, never the caller's copy: after an
-- erasure there is none, and nothing is given.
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
      -- computeReputation in reputation.ts: confirmed / (confirmed + dismissed + 1), 0.1 to 2.
      reputation_score = case when p_action = 'fixed' then rr.reputation_score else least(2.0, greatest(0.1,
        (rr.confirmed_bugs + v_confirmed)::double precision
          / (rr.confirmed_bugs + v_confirmed + rr.dismissed_reports + v_dismissed + 1))) end
  where rr.project_id = p_project_id and rr.reporter_token_hash = v_token;

  return jsonb_build_object('awarded', true, 'points', v_points);
end;
$$;

comment on function public.award_report_points_once(uuid, uuid, text, integer, boolean) is
  'Gives the reporter of a report the points of confirmed, fixed or dismissed, once per report and action. Service role only.';

revoke all on function public.award_report_points_once(uuid, uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.award_report_points_once(uuid, uuid, text, integer, boolean) to service_role;

CREATE OR REPLACE FUNCTION public.mushi_apply_reporter_feedback(
  p_report_id uuid,
  p_signal text,
  p_reporter_token_hash text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_report public.reports%ROWTYPE;
  v_child_id uuid;
BEGIN
  IF p_signal IS NULL OR p_signal NOT IN (
    'confirms', 'wrong_target', 'agent_fixed_wrong_thing', 'already_fixed', 'noise', 'not_fixed'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_SIGNAL');
  END IF;

  SELECT * INTO v_report
  FROM public.reports
  WHERE id = p_report_id
    AND reporter_token_hash = p_reporter_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  IF p_signal = 'confirms' AND v_report.status = 'verified' THEN
    RETURN jsonb_build_object('ok', true, 'code', 'ALREADY_APPLIED', 'report_id', p_report_id, 'status', 'verified');
  END IF;

  IF p_signal IN ('not_fixed', 'wrong_target', 'agent_fixed_wrong_thing') THEN
    SELECT id INTO v_child_id
    FROM public.reports
    WHERE parent_report_id = p_report_id
      AND status IN ('reopened', 'new', 'triaged', 'in_progress', 'fixing')
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_child_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'code', 'ALREADY_APPLIED', 'report_id', p_report_id, 'child_report_id', v_child_id, 'status', 'reopened');
    END IF;
  END IF;

  IF p_signal = 'confirms' AND v_report.status IN ('fixed', 'resolved') THEN
    UPDATE public.reports SET status = 'verified', verified_at = COALESCE(verified_at, now()), updated_at = now() WHERE id = p_report_id;
    RETURN jsonb_build_object('ok', true, 'code', 'VERIFIED', 'report_id', p_report_id, 'status', 'verified');
  END IF;

  IF p_signal IN ('not_fixed', 'wrong_target', 'agent_fixed_wrong_thing') AND v_report.status IN ('fixed', 'resolved', 'verified') THEN
    INSERT INTO public.reports (project_id, category, description, summary, environment, reporter_token_hash, reporter_user_id, status, parent_report_id, reopened_at, app_version, custom_metadata)
    VALUES (v_report.project_id, v_report.category, COALESCE(NULLIF(trim(p_note), ''), v_report.description), COALESCE(v_report.summary, 'Regression reopen'), v_report.environment, p_reporter_token_hash, v_report.reporter_user_id, 'reopened', p_report_id, now(), v_report.app_version, jsonb_build_object('reopen_reason', p_signal, 'reopened_from', p_report_id::text)
      || CASE WHEN v_report.custom_metadata ->> 'rewardsAnswer' = 'no' THEN jsonb_build_object('rewardsAnswer', 'no') ELSE '{}'::jsonb END)
    RETURNING id INTO v_child_id;

    UPDATE public.reports SET regression_count = regression_count + 1, status = CASE WHEN status = 'verified' THEN 'reopened' ELSE status END, reopened_at = now(), updated_at = now() WHERE id = p_report_id;

    RETURN jsonb_build_object('ok', true, 'code', 'REOPENED', 'report_id', p_report_id, 'child_report_id', v_child_id, 'status', 'reopened');
  END IF;

  RETURN jsonb_build_object('ok', true, 'code', 'SIGNAL_RECORDED', 'report_id', p_report_id, 'status', v_report.status);
END;
$$;

revoke all on function public.mushi_apply_reporter_feedback(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.mushi_apply_reporter_feedback(uuid, text, text, text) to service_role;

-- Only for this file: a migration that runs after it in the same session has its own limit.
reset lock_timeout;

notify pgrst, 'reload schema';
