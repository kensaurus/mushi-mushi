-- =============================================================================
-- reports.reporter_kind: a report the app's own team wrote is not an end user's
--
-- Review r7 S2 (measured 2026-12-10): the fill rule of 20261207140000 calls any widget, SDK,
-- API or voice report 'end_user' without checking who sent it. On mushi-mushi, 11 of 15
-- 'end_user' widget reports in 30 days had reports.reporter_user_id = a member of the
-- project's organization (the console reports its own bugs through its own widget); other
-- apps had none. Those reports counted as "Your users" on Home and in promise health, and
-- got end-user close notices.
--
-- The rule (_shared/reporter-kind.ts rule 6): a report the source rules call 'end_user' is
-- 'operator' when its reporter is a member of the project's organization:
--   - reports.reporter_user_id is that member's auth.users id, or
--   - the report's end_users row is JWT-verified (jwt_verified_at set) and its jwt_subject is.
-- end_users.external_user_id is not read. Note: after a JWT-verified link the server writes the
-- host app's own user id into reports.reporter_user_id (api/helpers.ts), so that column can hold a
-- host-app id; it matches a member only if that id equals the member's auth.users id (the
-- Mushi Mushi app itself, where the match is intended, or a UUID collision).
-- reporter_user_id is client-claimed (SDK metadata.user). Accepted (lead, on the owner's
-- delegation, review r7): a forged id can only relabel the forger's own report; it cannot
-- hide anyone else's.
--
-- An AI agent's own account (secret MUSHI_AGENT_USER_IDS) makes the report 'agent'. The
-- database cannot read that secret and no table lists agent accounts, so that half is
-- decided in TS at insert (api/helpers.ts sets reporter_kind itself, and a kind the writer
-- set wins here). Elsewhere an agent account is a member, so its reports read 'operator'.
--
-- What changes:
--   report_reporter_on_team()   the membership check (service role only).
--   reports_reporter_kind_fill  also checks the team on insert; and on an update of
--                               reporter_user_id or end_user_id (the verified-identity link
--                               runs after insert), turns 'end_user' into 'operator'. It
--                               never turns any other kind into another.
--   existing rows               'end_user' rows whose reporter is on the team are recomputed
--                               to 'operator': a derived column, idempotent. Expected on the
--                               hosted project 2026-12-11: 12 rows (11 in the last 30 days),
--                               all mushi-mushi. updated_at is left as it was.
--
-- ROLLBACK (the stored kinds are not restored; 20261207140000's function body restores the
-- insert rule):
--   drop trigger if exists reports_reporter_kind_fill on public.reports;
--   create trigger reports_reporter_kind_fill before insert on public.reports
--     for each row execute function public.reports_reporter_kind_fill();
--   -- then re-run the function body from 20261207140000
--   drop function if exists public.report_reporter_on_team(uuid, text, uuid);
-- Verify after apply:
--   select pg_get_triggerdef(oid) from pg_trigger where tgname = 'reports_reporter_kind_fill';
--     -- BEFORE INSERT OR UPDATE OF reporter_user_id, end_user_id
--   select count(*) from public.reports
--    where reporter_kind = 'end_user' and public.report_reporter_on_team(project_id, reporter_user_id, end_user_id);  -- 0
-- =============================================================================

create or replace function public.report_reporter_on_team(
  p_project_id uuid,
  p_reporter_user_id text,
  p_end_user_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org uuid;
  rid text := lower(btrim(coalesce(p_reporter_user_id, '')));
begin
  if p_project_id is null then return false; end if;
  select p.organization_id into org from public.projects p where p.id = p_project_id;
  if org is null then return false; end if;

  if rid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and exists (select 1 from public.organization_members m
                  where m.organization_id = org and m.user_id = rid::uuid) then
    return true;
  end if;

  if p_end_user_id is not null then
    return exists (
      select 1
        from public.end_users e
        join public.organization_members m
          on m.organization_id = org
         and m.user_id::text = lower(btrim(e.jwt_subject))
       where e.id = p_end_user_id
         and e.jwt_verified_at is not null
         and e.jwt_subject is not null
    );
  end if;
  return false;
end;
$$;

revoke all on function public.report_reporter_on_team(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.report_reporter_on_team(uuid, text, uuid) to service_role;

comment on function public.report_reporter_on_team(uuid, text, uuid) is
  'True when a report''s reporter is a member of its project''s organization: reporter_user_id, '
  'or a JWT-verified end user''s jwt_subject (never external_user_id). reporter-kind.ts rule 6.';

create or replace function public.reports_reporter_kind_fill()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.reporter_kind is null then
      new.reporter_kind := public.report_reporter_kind_of(
        new.source,
        new.custom_metadata ->> 'source',
        new.custom_metadata ->> 'filed_via',
        new.environment ->> 'platform',
        new.proactive_trigger
      );
      if new.reporter_kind = 'end_user'
         and public.report_reporter_on_team(new.project_id, new.reporter_user_id, new.end_user_id) then
        new.reporter_kind := 'operator';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE OF reporter_user_id, end_user_id: the reporter became known after insert.
  if new.reporter_kind = 'end_user'
     and (new.reporter_user_id is distinct from old.reporter_user_id
          or new.end_user_id is distinct from old.end_user_id)
     and public.report_reporter_on_team(new.project_id, new.reporter_user_id, new.end_user_id) then
    new.reporter_kind := 'operator';
  end if;
  return new;
end;
$$;

revoke all on function public.reports_reporter_kind_fill() from public, anon, authenticated;

drop trigger if exists reports_reporter_kind_fill on public.reports;
create trigger reports_reporter_kind_fill
  before insert or update of reporter_user_id, end_user_id on public.reports
  for each row execute function public.reports_reporter_kind_fill();

-- Existing rows: recompute the derived kind by the new rule. Only 'end_user' rows can change.
-- updated_at stays: this corrects who wrote a report, it does not edit the report.
-- Hosted has one stamp trigger (reports_updated_at); a database built from migrations also has
-- set_reports_updated_at (20260416000000). Both are switched off around the update when present.
do $$
declare
  stamp text;
  stamps text[] := array(
    select tgname::text from pg_trigger
     where tgrelid = 'public.reports'::regclass and not tgisinternal and tgenabled <> 'D'
       and tgname in ('reports_updated_at', 'set_reports_updated_at')
  );
begin
  foreach stamp in array stamps loop
    execute format('alter table public.reports disable trigger %I', stamp);
  end loop;
  update public.reports r
     set reporter_kind = 'operator'
   where r.reporter_kind = 'end_user'
     and public.report_reporter_on_team(r.project_id, r.reporter_user_id, r.end_user_id);
  foreach stamp in array stamps loop
    execute format('alter table public.reports enable trigger %I', stamp);
  end loop;
end $$;

comment on column public.reports.reporter_kind is
  'Who wrote the report: end_user, operator (a team member), agent or machine. Filled on insert '
  'by reports_reporter_kind_fill (rules: _shared/reporter-kind.ts); a member of the project''s '
  'organization (reporter_user_id, or a JWT-verified end user''s jwt_subject) is operator, '
  'never end_user (20261216200000).';
