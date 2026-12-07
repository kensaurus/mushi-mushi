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
--   7. While an erasure waits, the person's reports are marked restricted
--      (reports.restricted_at; GDPR Art. 18): no AI runs, no notifications.
--      Triggers on the requests set the mark, and clear it only when a person
--      rejects the request or sets it back to pending; a report the person
--      sends meanwhile is marked as it arrives. The code that runs AI or sends
--      notifications skips marked reports. A marked report not yet classified
--      is parked (processing_attempts = 1000), so pipeline recovery leaves it
--      alone; once the mark is gone, the daily sweep puts back at most 20 a
--      run and recovery classifies them.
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
--   drop trigger data_subject_requests_restrict on public.data_subject_requests;
--   drop trigger reports_restrict_on_arrival on public.reports;
--   drop function public.requeue_parked_reports(integer);
--   update public.reports set restricted_at = null, processing_attempts = 0
--     where restricted_at is not null or processing_attempts = 1000;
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

-- 6. Restricted while an erasure waits ----------------------------------------
alter table public.reports add column if not exists restricted_at timestamptz;
create index if not exists reports_restricted_idx on public.reports (project_id) where restricted_at is not null;

-- Mark or clear one person's reports in one app, matched the way erase_subject matches them.
create or replace function private.restrict_subject_reports(p_project_id uuid, p_external_user_id text, p_on boolean)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_n integer;
begin
  update public.reports r
     set restricted_at = case when p_on then coalesce(r.restricted_at, now()) else null end,
         -- Parked: pipeline recovery skips it until the daily sweep puts it back.
         processing_attempts = case when p_on and r.status in ('new', 'queued') then 1000 else r.processing_attempts end
    from public.erase_subject_scope(p_project_id, p_external_user_id) s
   where r.project_id = p_project_id
     and (r.restricted_at is null) = p_on
     and (r.end_user_id = s.end_user_id
          or r.reporter_user_id = p_external_user_id
          or r.reporter_token_hash = any(coalesce(s.token_hashes, '{}'::text[])));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function private.restrict_subject_reports(uuid, text, boolean) from public, anon, authenticated;

-- The apps a waiting request covers: its own, or every app of the organization
-- when the identity goes too (the person's own delete, or erase_identity).
create or replace function private.restriction_scope(p_request public.data_subject_requests)
returns setof uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select p.id from public.projects p
   where p.id = p_request.project_id
      or ((p_request.erase_identity or p_request.source = 'person')
          and p.organization_id = (select organization_id from public.projects where id = p_request.project_id));
$$;
revoke all on function private.restriction_scope(public.data_subject_requests) from public, anon, authenticated;

create or replace function private.data_subject_requests_restrict()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_project uuid;
  v_waits   boolean := new.status = 'waiting_legal_hold' and new.request_type = 'deletion' and new.subject_id is not null;
  -- Only a person withdrawing the request clears the mark: in_progress or a failed erasure keep it.
  v_waited  boolean := tg_op = 'UPDATE' and old.status = 'waiting_legal_hold' and old.subject_id is not null
                       and new.status in ('rejected', 'pending');
begin
  if v_waits then
    for v_project in select private.restriction_scope(new) loop
      perform private.restrict_subject_reports(v_project, new.subject_id, true);
    end loop;
  elsif v_waited then
    -- Rejected or set back by a person: the mark goes, unless another waiting request still covers the app.
    for v_project in select private.restriction_scope(old) loop
      if not exists (
        select 1 from public.data_subject_requests d
         where d.id <> old.id and d.status = 'waiting_legal_hold' and d.subject_id = old.subject_id
           and v_project in (select private.restriction_scope(d))
      ) then
        perform private.restrict_subject_reports(v_project, old.subject_id, false);
      end if;
    end loop;
  end if;
  return null;
end;
$$;

drop trigger if exists data_subject_requests_restrict on public.data_subject_requests;
create trigger data_subject_requests_restrict
  after insert or update of status, subject_id, erase_identity on public.data_subject_requests
  for each row execute function private.data_subject_requests_restrict();

-- A report the person sends while their erasure waits is marked as it arrives.
create or replace function private.reports_restrict_on_arrival()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  -- Nobody waiting (almost always): one probe of the empty partial index, nothing else.
  if not exists (select 1 from public.data_subject_requests where status = 'waiting_legal_hold') then
    return new;
  end if;
  if exists (
    select 1 from public.data_subject_requests d
     where d.status = 'waiting_legal_hold' and d.request_type = 'deletion' and d.subject_id is not null
       and (d.subject_id = new.reporter_user_id
            or d.subject_id = (select e.external_user_id from public.end_users e where e.id = new.end_user_id))
       and new.project_id in (select private.restriction_scope(d))
  ) then
    new.restricted_at := now();
    new.processing_attempts := 1000;
  end if;
  return new;
end;
$$;

drop trigger if exists reports_restrict_on_arrival on public.reports;
create trigger reports_restrict_on_arrival
  before insert on public.reports
  for each row execute function private.reports_restrict_on_arrival();

create index if not exists data_subject_requests_waiting_idx on public.data_subject_requests (subject_id) where status = 'waiting_legal_hold';
-- Parked reports whose mark is gone, for the daily sweep to put back.
create index if not exists reports_parked_idx on public.reports (created_at) where processing_attempts = 1000;

-- Put back at most p_limit parked reports whose mark is gone; pipeline recovery then classifies them.
create or replace function public.requeue_parked_reports(p_limit integer default 20)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_n integer;
begin
  update public.reports r
     set processing_attempts = 0
   where r.id in (
           select x.id from public.reports x
            where x.processing_attempts = 1000 and x.restricted_at is null and x.status in ('new', 'queued')
            order by x.created_at
            limit least(greatest(coalesce(p_limit, 20), 0), 20))
     and r.processing_attempts = 1000
     and r.restricted_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.requeue_parked_reports(integer) from public, anon, authenticated;
grant execute on function public.requeue_parked_reports(integer) to service_role;

reset lock_timeout;
