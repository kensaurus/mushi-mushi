-- =============================================================================
-- 20261224192000_quest_completion_once
--
-- A quest gives the bonus that was set for it, once each time it is completed.
-- Apply BEFORE deploying `api-loop`, which serves the rewards routes. Until it is applied no quest
-- is completed and the log says so; a person's progress stays where it is.
--
--   complete_quest_once   does the last step in ONE transaction: the progress row becomes completed
--                         and the bonus goes into the activity log. If one fails, neither is kept and
--                         the person can do the last step again. A quest that is not repeatable is
--                         completed once per person, for good. A repeatable one is completed at most
--                         once per person and UTC day; if it is too early, the progress stays at its
--                         last step and can be finished the next day. Without a yes to rewards nothing
--                         is completed and nothing is given.
--
-- quest_progress_one_completed is dropped: it allowed one completed row per person and quest, so a
-- repeatable quest could not be completed twice. quest_progress_one_in_progress stays.
--
-- Nothing is filled in: when this was written no completion had been recorded.
--
-- Rollback (functions first, then):
--   drop function if exists public.complete_quest_once(uuid, uuid, integer);
--   create unique index if not exists quest_progress_one_completed on public.quest_progress
--     (quest_id, end_user_id) where status = 'completed';   -- fails once somebody completed one twice
--
-- Verification (after apply):
--   select proacl from pg_proc where proname = 'complete_quest_once';  -- service_role only
-- =============================================================================
set local lock_timeout = '3s';

drop index if exists public.quest_progress_one_completed;

create or replace function public.complete_quest_once(
  p_progress_id uuid,
  p_project_id uuid,
  p_step integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_person uuid;
  v_yes boolean;
  v_progress public.quest_progress%rowtype;
  v_quest public.reward_quests%rowtype;
  v_activity uuid;
begin
  select qp.end_user_id into v_person from public.quest_progress qp where qp.id = p_progress_id;
  if not found then
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'no_progress');
  end if;

  -- The person first: two completions of one person wait for each other here, and an erasure or a
  -- "no" that comes at the same moment is either seen below or waits.
  select eu.opted_in_to_rewards and eu.rewards_consent_at is not null and eu.rewards_consent_text is not null
    into v_yes
  from public.end_users eu where eu.id = v_person for no key update;
  if v_yes is not true then
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'not_opted_in');
  end if;

  select * into v_progress from public.quest_progress qp where qp.id = p_progress_id for update;
  if not found or v_progress.status <> 'in_progress' or v_progress.next_step_index is distinct from p_step
     or v_progress.expires_at < now() then
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'not_at_this_step');
  end if;

  select * into v_quest from public.reward_quests q
  where q.id = v_progress.quest_id and q.organization_id = v_progress.organization_id
    and q.enabled and (q.project_id is null or q.project_id = p_project_id)
  for share;
  if not found or p_step + 1 < jsonb_array_length(v_quest.steps) then
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'not_the_last_step');
  end if;

  if not v_quest.repeatable and exists (
    select 1 from public.quest_progress qp
    where qp.quest_id = v_quest.id and qp.end_user_id = v_person and qp.status = 'completed'
  ) then
    update public.quest_progress set status = 'abandoned' where id = p_progress_id;
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'already_completed');
  end if;

  -- The day is the UTC day, whatever time zone the session has.
  if v_quest.repeatable and exists (
    select 1 from public.quest_progress qp
    where qp.quest_id = v_quest.id and qp.end_user_id = v_person and qp.status = 'completed'
      and (qp.completed_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date
  ) then
    return jsonb_build_object('completed', false, 'points', 0, 'reason', 'already_today');
  end if;

  if v_quest.completion_points > 0 then
    -- The trigger on this table adds the points to the person's totals.
    insert into public.end_user_activity (end_user_id, organization_id, project_id, action, points_awarded, metadata)
    values (v_person, v_quest.organization_id, p_project_id, 'quest_completed:' || v_quest.id, v_quest.completion_points,
      jsonb_build_object('quest_id', v_quest.id, 'quest_name', v_quest.name))
    returning id into v_activity;
  end if;

  update public.quest_progress
  set status = 'completed', next_step_index = p_step + 1, completed_at = now(), completing_activity_id = v_activity
  where id = p_progress_id;

  return jsonb_build_object('completed', true, 'points', v_quest.completion_points);
end;
$$;

comment on function public.complete_quest_once(uuid, uuid, integer) is
  'Completes a quest at its last step and gives its bonus, in one transaction. Service role only.';

comment on column public.quest_progress.completing_activity_id is
  'The end_user_activity row that holds the bonus. Null when the quest has none, or once that row is past the 90 days the log keeps.';

revoke all on function public.complete_quest_once(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.complete_quest_once(uuid, uuid, integer) to service_role;
