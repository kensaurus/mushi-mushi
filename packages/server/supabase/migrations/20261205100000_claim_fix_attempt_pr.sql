-- One pull request per bug (ADR 0075 §6): move pr_url onto a newer attempt
-- of the same report in one transaction.
--
-- uq_fix_attempts_pr_url lets one row hold a PR URL. A client that clears
-- the holder and then writes the new row can lose the URL when the second
-- write fails, and two outcomes with the same millisecond can take it back
-- from each other. This function locks both rows, compares created_at at
-- full timestamptz precision, and releases the holder only in the same
-- transaction that saves the new row. A failed write rolls the release
-- back, so the holder keeps the URL and its merge-queue entry.
--
-- Outcomes: claimed, transferred, already_mine, not_newer, other_report,
-- not_found, lost_race. service_role only. The patch helper is not granted.

create or replace function public.fix_attempt_apply_pr_patch(
  p_attempt_id uuid,
  p_pr_url text,
  p_patch jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_id uuid;
  v_patch jsonb := coalesce(p_patch, '{}'::jsonb);
begin
  update public.fix_attempts set
    pr_url = p_pr_url,
    pr_number = case when v_patch ? 'pr_number' then (v_patch->>'pr_number')::integer else pr_number end,
    pr_state = case when v_patch ? 'pr_state' then v_patch->>'pr_state' else pr_state end,
    branch = case when v_patch ? 'branch' then v_patch->>'branch' else branch end,
    branch_name = case when v_patch ? 'branch_name' then v_patch->>'branch_name' else branch_name end,
    commit_sha = case when v_patch ? 'commit_sha' then v_patch->>'commit_sha' else commit_sha end,
    status = case when v_patch ? 'status' then v_patch->>'status' else status end,
    files_changed = case
      when v_patch ? 'files_changed' and jsonb_typeof(v_patch->'files_changed') = 'array'
        then array(select jsonb_array_elements_text(v_patch->'files_changed'))
      when v_patch ? 'files_changed' then null
      else files_changed
    end,
    lines_changed = case when v_patch ? 'lines_changed' then (v_patch->>'lines_changed')::integer else lines_changed end,
    summary = case when v_patch ? 'summary' then v_patch->>'summary' else summary end,
    rationale = case when v_patch ? 'rationale' then v_patch->>'rationale' else rationale end,
    review_passed = case when v_patch ? 'review_passed' then (v_patch->>'review_passed')::boolean else review_passed end,
    review_reasoning = case when v_patch ? 'review_reasoning' then v_patch->>'review_reasoning' else review_reasoning end,
    error = case when v_patch ? 'error' then v_patch->>'error' else error end,
    failure_category = case when v_patch ? 'failure_category' then v_patch->>'failure_category' else failure_category end,
    completed_at = case when v_patch ? 'completed_at' then (v_patch->>'completed_at')::timestamptz else completed_at end,
    spec_validation_warnings = case when v_patch ? 'spec_validation_warnings' then v_patch->'spec_validation_warnings' else spec_validation_warnings end,
    llm_model = case when v_patch ? 'llm_model' then v_patch->>'llm_model' else llm_model end,
    llm_input_tokens = case when v_patch ? 'llm_input_tokens' then (v_patch->>'llm_input_tokens')::integer else llm_input_tokens end,
    llm_output_tokens = case when v_patch ? 'llm_output_tokens' then (v_patch->>'llm_output_tokens')::integer else llm_output_tokens end,
    updated_at = now()
  where id = p_attempt_id
  returning id into v_id;
  return v_id;
end;
$fn$;

create or replace function public.claim_fix_attempt_pr(
  p_attempt_id uuid,
  p_pr_url text,
  p_patch jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_target public.fix_attempts%rowtype;
  v_holder public.fix_attempts%rowtype;
  v_released uuid;
  v_saved uuid;
begin
  if p_pr_url is null or btrim(p_pr_url) = '' then
    return jsonb_build_object('outcome', 'error', 'error', 'missing pr url');
  end if;

  -- Lock every row this claim might write, in id order, so two claims cannot deadlock.
  perform 1
    from public.fix_attempts
   where id = p_attempt_id
      or pr_url = p_pr_url
   order by id
     for update;

  select * into v_target from public.fix_attempts where id = p_attempt_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_target.pr_url is not distinct from p_pr_url then
    v_saved := public.fix_attempt_apply_pr_patch(p_attempt_id, p_pr_url, p_patch);
    if v_saved is null then
      raise exception 'claim_fix_attempt_pr target % was not updated', p_attempt_id using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'already_mine');
  end if;

  -- The holder is the one row the unique index counts: a combined fix's
  -- other rows (combined_into set, ADR 0111) carry the lead's URL too.
  select * into v_holder
    from public.fix_attempts
   where pr_url = p_pr_url
     and id <> p_attempt_id
     and combined_into is null;

  if not found then
    v_saved := public.fix_attempt_apply_pr_patch(p_attempt_id, p_pr_url, p_patch);
    if v_saved is null then
      raise exception 'claim_fix_attempt_pr target % was not updated', p_attempt_id using errcode = 'P0001';
    end if;
    return jsonb_build_object('outcome', 'claimed');
  end if;

  if v_holder.project_id is distinct from v_target.project_id
     or v_holder.report_id is distinct from v_target.report_id then
    return jsonb_build_object('outcome', 'other_report');
  end if;

  -- Full timestamp precision. Equal, older, or null keeps the holder,
  -- so two late outcomes cannot take the PR back from each other.
  if v_target.created_at is null
     or v_holder.created_at is null
     or v_target.created_at <= v_holder.created_at then
    return jsonb_build_object('outcome', 'not_newer');
  end if;

  update public.fix_attempts
     set pr_url = null,
         superseded_by = p_attempt_id,
         updated_at = now()
   where id = v_holder.id
     and pr_url = p_pr_url
  returning id into v_released;

  if v_released is null then
    return jsonb_build_object('outcome', 'lost_race');
  end if;

  v_saved := public.fix_attempt_apply_pr_patch(p_attempt_id, p_pr_url, p_patch);
  if v_saved is null then
    raise exception 'claim_fix_attempt_pr target % was not updated', p_attempt_id using errcode = 'P0001';
  end if;

  update public.fix_merge_queue
     set state = 'removed',
         detail = 'A newer attempt pushed a new commit to this pull request; it is reviewed again.',
         updated_at = now(),
         claimed_until = null
   where fix_attempt_id = v_holder.id
     and state in ('queued', 'waiting', 'resolving', 'blocked');

  return jsonb_build_object('outcome', 'transferred', 'from_attempt_id', v_holder.id);
end;
$fn$;

revoke all on function public.fix_attempt_apply_pr_patch(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.claim_fix_attempt_pr(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_fix_attempt_pr(uuid, text, jsonb) to service_role;

comment on function public.claim_fix_attempt_pr(uuid, text, jsonb) is
  'Attach pr_url to a fix attempt. A newer attempt of the same report takes it from the holder in the same transaction; an older attempt, an equal timestamp, or another report changes nothing.';

notify pgrst, 'reload schema';
