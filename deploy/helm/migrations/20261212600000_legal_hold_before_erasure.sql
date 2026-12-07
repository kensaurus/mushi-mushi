-- 20261212600000_legal_hold_before_erasure
--
-- A legal hold wins over an erasure, never silently (legal review L1, 2026-12-07).
--
--   1. A hold needs a reason and a review date between today and 6 months
--      from today, checked when the hold starts and when the date changes.
--      So a hold is extended without lifting it, and an overdue date never
--      blocks another edit. When a hold ends, the end time is kept (finishing
--      waiting erasures 7 days later reads it).
--   2. erase_subject and erase_end_user refuse while a hold covers the data,
--      raising LEGAL_HOLD. The API checks first, before any file is deleted;
--      this is the second check, inside the transaction that deletes rows.
--      The old bodies are kept unchanged under new names, callable only
--      through the checked functions.
--   3. erase_subject_despite_hold: the console's "erase anyway", with a typed
--      reason. Service role only; the API audits it first and refuses API keys.
--      The override names one app, so it never lifts another app's hold.
--   4. Deleting a project on hold is refused, whoever or whatever deletes it.
--      Today an organization with apps cannot be deleted, and an account delete
--      only clears projects.owner_id; a cascade added later is covered too.
--   5. Data requests can wait for a hold: status waiting_legal_hold, the time
--      the wait started, and where the request came from. An erasure sent by
--      an app's backend has no email, so subject_email may be empty.
--   6. Erasing the organization-wide identity while ANOTHER app is on hold:
--      this app's data goes, the identity stays, and the result says so.
--
-- Known limit 1: the row lock in erase_subject holds back a change to an existing
-- policy row. An app with no policy row yet has nothing to lock, so a first
-- hold created in that same moment does not wait.
-- Known limit 2: files are deleted before the rows. A hold placed on the same
-- app while its files are being deleted keeps the rows, but the files already
-- deleted are gone.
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
--   (the added columns, the two private helpers and the wider status check can stay)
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
declare
  v_starts       boolean;
  v_check_reason boolean;
  v_check_review boolean;
begin
  if new.legal_hold then
    v_starts := tg_op = 'INSERT';
    if not v_starts then
      v_starts := not coalesce(old.legal_hold, false);
    end if;
    if v_starts then
      new.legal_hold_set_at := now();
    else
      new.legal_hold_set_at := old.legal_hold_set_at;
    end if;
    new.legal_hold_ended_at := null;
    v_check_reason := v_starts;
    v_check_review := v_starts;
    if not v_starts then
      v_check_reason := new.legal_hold_reason is distinct from old.legal_hold_reason;
      v_check_review := new.legal_hold_review_at is distinct from old.legal_hold_review_at;
    end if;
    if v_check_reason and coalesce(btrim(new.legal_hold_reason), '') = '' then
      raise exception 'LEGAL_HOLD_REASON: a legal hold needs a reason' using errcode = '23514';
    end if;
    if v_check_review and (
         new.legal_hold_review_at is null
         or new.legal_hold_review_at < current_date
         or new.legal_hold_review_at > (current_date + interval '6 months')::date) then
      raise exception 'LEGAL_HOLD_REVIEW: the review date must be between today and 6 months from today' using errcode = '23514';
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

-- True when an app of the organization, other than p_except, is on hold.
create or replace function private.org_on_legal_hold(p_organization_id uuid, p_except uuid default null)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select exists (
    select 1
      from public.projects pr
      join public.project_retention_policies p on p.project_id = pr.id and p.legal_hold
     where pr.organization_id = p_organization_id
       and pr.id is distinct from p_except
  );
$$;
revoke all on function private.org_on_legal_hold(uuid, uuid) from public, anon, authenticated;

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
declare
  v_org  uuid := (select organization_id from public.projects where id = p_project_id);
  v_kept boolean := false;
begin
  -- Locks the policy rows of the whole organization, so a hold set during the
  -- erasure waits for it.
  perform 1
     from public.project_retention_policies p
     join public.projects pr on pr.id = p.project_id
    where p.project_id = p_project_id or pr.organization_id = v_org
    order by p.project_id
      for share of p;
  if private.project_on_legal_hold(p_project_id)
     and coalesce(current_setting('mushi.legal_hold_override', true), '') <> p_project_id::text then
    raise exception 'LEGAL_HOLD: this app is on legal hold; nothing was erased' using errcode = 'P0001';
  end if;
  v_kept := p_erase_identity and private.org_on_legal_hold(v_org, p_project_id);
  return public.erase_subject_unchecked(p_project_id, p_external_user_id, p_erase_identity and not v_kept)
         || case when v_kept then '{"identity": "kept: legal hold on another app"}'::jsonb else '{}'::jsonb end;
end;
$$;

create or replace function public.erase_end_user(p_end_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  -- Inside "erase anyway" the override names the one app whose hold is set aside.
  if private.org_on_legal_hold(
       (select e.organization_id from public.end_users e where e.id = p_end_user_id),
       nullif(current_setting('mushi.legal_hold_override', true), '')::uuid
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
  perform set_config('mushi.legal_hold_override', p_project_id::text, true);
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
-- Security definer: whichever role runs the delete (supabase_auth_admin cannot
-- read the policies table), the hold is read the same way.
create or replace function private.projects_refuse_delete_on_legal_hold()
returns trigger
language plpgsql
security definer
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
  -- When a waiting erasure runs, once its hold has ended. Shown on the Compliance page.
  add column if not exists erase_after timestamptz,
  add column if not exists erase_identity boolean not null default false,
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
