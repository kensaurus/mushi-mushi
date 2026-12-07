-- 20261212300400_legal_hold_before_erasure
--
-- A legal hold wins over an erasure, never silently (legal review L1, 2026-12-07).
--
--   1. A hold needs a reason and a review date at most 6 months after it is
--      set; when it ends, the end time is kept (finishing waiting erasures
--      7 days later reads it).
--   2. erase_subject and erase_end_user refuse while a hold covers the data,
--      raising LEGAL_HOLD. The API checks first, before any file is deleted;
--      this is the second check, inside the transaction that deletes rows.
--      The old bodies are kept unchanged under new names, callable only
--      through the checked functions.
--   3. erase_subject_despite_hold: the console's "erase anyway", with a typed
--      reason. Service role only; the API audits it first and refuses API keys.
--   4. Deleting a project on hold is refused, so is deleting its organization
--      or its owner's account, which delete the project with it.
--   5. Data requests can wait for a hold: status waiting_legal_hold, the time
--      the wait started, and where the request came from. An erasure sent by
--      an app's backend has no email, so subject_email may be empty.
--
-- Rollback (in this order):
--   drop trigger projects_refuse_delete_on_legal_hold on public.projects;
--   drop function public.erase_subject(uuid, text, boolean);
--   alter function public.erase_subject_unchecked(uuid, text, boolean) rename to erase_subject;
--   drop function public.erase_end_user(uuid);
--   alter function public.erase_end_user_unchecked(uuid) rename to erase_end_user;
--   grant execute on function public.erase_subject(uuid, text, boolean), public.erase_end_user(uuid) to service_role;
--   drop function public.erase_subject_despite_hold(uuid, text, boolean, text);
--   drop trigger project_retention_policies_hold_rules on public.project_retention_policies;
--   (the added columns and the wider status check can stay)
set lock_timeout = '3s';

-- 1. Hold rules -------------------------------------------------------------
alter table public.project_retention_policies
  add column if not exists legal_hold_review_at date,
  add column if not exists legal_hold_set_at timestamptz,
  add column if not exists legal_hold_ended_at timestamptz;

create or replace function private.project_retention_hold_rules()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.legal_hold then
    if coalesce(btrim(new.legal_hold_reason), '') = '' then
      raise exception 'LEGAL_HOLD_REASON: a legal hold needs a reason' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' or not coalesce(old.legal_hold, false) then
      new.legal_hold_set_at := now();
      new.legal_hold_ended_at := null;
    end if;
    if new.legal_hold_review_at is null
       or new.legal_hold_review_at > (coalesce(new.legal_hold_set_at, now()) + interval '6 months')::date then
      raise exception 'LEGAL_HOLD_REVIEW: a legal hold needs a review date within 6 months' using errcode = '23514';
    end if;
  elsif tg_op = 'UPDATE' and coalesce(old.legal_hold, false) then
    new.legal_hold_ended_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists project_retention_policies_hold_rules on public.project_retention_policies;
create trigger project_retention_policies_hold_rules
  before insert or update on public.project_retention_policies
  for each row execute function private.project_retention_hold_rules();

create or replace function private.project_on_legal_hold(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (select 1 from public.project_retention_policies p where p.project_id = p_project_id and p.legal_hold);
$$;
revoke all on function private.project_on_legal_hold(uuid) from public, anon, authenticated;

-- 2. Erasure refuses under a hold ------------------------------------------
do $$
begin
  if to_regprocedure('public.erase_subject_unchecked(uuid, text, boolean)') is null then
    alter function public.erase_subject(uuid, text, boolean) rename to erase_subject_unchecked;
  end if;
  if to_regprocedure('public.erase_end_user_unchecked(uuid)') is null then
    alter function public.erase_end_user(uuid) rename to erase_end_user_unchecked;
  end if;
end $$;
revoke all on function public.erase_subject_unchecked(uuid, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.erase_end_user_unchecked(uuid) from public, anon, authenticated, service_role;

create or replace function public.erase_subject(
  p_project_id uuid,
  p_external_user_id text,
  p_erase_identity boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
set statement_timeout = '120s'
as $$
begin
  -- Locks the policy row, so a hold set during the erasure waits for it.
  perform 1 from public.project_retention_policies where project_id = p_project_id for share;
  if private.project_on_legal_hold(p_project_id)
     and coalesce(current_setting('mushi.legal_hold_override', true), '') <> 'on' then
    raise exception 'LEGAL_HOLD: this app is on legal hold; nothing was erased' using errcode = 'P0001';
  end if;
  return public.erase_subject_unchecked(p_project_id, p_external_user_id, p_erase_identity);
end;
$$;

create or replace function public.erase_end_user(p_end_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if exists (
    select 1
      from public.end_users e
      join public.projects pr on pr.organization_id = e.organization_id
      join public.project_retention_policies p on p.project_id = pr.id and p.legal_hold
     where e.id = p_end_user_id
  ) then
    raise exception 'LEGAL_HOLD: an app this person used is on legal hold; nothing was erased' using errcode = 'P0001';
  end if;
  return public.erase_end_user_unchecked(p_end_user_id);
end;
$$;

-- 3. Erase anyway, with a reason -------------------------------------------
create or replace function public.erase_subject_despite_hold(
  p_project_id uuid,
  p_external_user_id text,
  p_erase_identity boolean,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
set statement_timeout = '120s'
as $$
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'LEGAL_HOLD_OVERRIDE_REASON: give a reason of at least 10 characters' using errcode = '22023';
  end if;
  perform set_config('mushi.legal_hold_override', 'on', true);
  return public.erase_subject(p_project_id, p_external_user_id, p_erase_identity);
end;
$$;

revoke all on function public.erase_subject(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.erase_end_user(uuid) from public, anon, authenticated;
revoke all on function public.erase_subject_despite_hold(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.erase_subject(uuid, text, boolean) to service_role;
grant execute on function public.erase_end_user(uuid) to service_role;
grant execute on function public.erase_subject_despite_hold(uuid, text, boolean, text) to service_role;

-- 4. A held app is not deleted ----------------------------------------------
create or replace function private.projects_refuse_delete_on_legal_hold()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if exists (select 1 from public.project_retention_policies p where p.project_id = old.id and p.legal_hold) then
    raise exception 'LEGAL_HOLD: % is on legal hold. Lift the hold in Compliance > Retention first; nothing was deleted', old.name
      using errcode = 'P0001';
  end if;
  return old;
end;
$$;

drop trigger if exists projects_refuse_delete_on_legal_hold on public.projects;
create trigger projects_refuse_delete_on_legal_hold
  before delete on public.projects
  for each row execute function private.projects_refuse_delete_on_legal_hold();

-- 5. Requests can wait for a hold ---------------------------------------------
alter table public.data_subject_requests alter column subject_email drop not null;
alter table public.data_subject_requests
  add column if not exists hold_waiting_since timestamptz,
  add column if not exists source text not null default 'console';
alter table public.data_subject_requests drop constraint if exists data_subject_requests_status_check;
alter table public.data_subject_requests add constraint data_subject_requests_status_check
  check (status = any (array['pending', 'in_progress', 'completed', 'rejected', 'waiting_legal_hold']));
alter table public.data_subject_requests drop constraint if exists data_subject_requests_source_check;
alter table public.data_subject_requests add constraint data_subject_requests_source_check
  check (source = any (array['console', 'app_backend', 'person']));
alter table public.data_subject_requests drop constraint if exists data_subject_requests_who;
alter table public.data_subject_requests add constraint data_subject_requests_who
  check (subject_email is not null or subject_id is not null) not valid;

reset lock_timeout;
