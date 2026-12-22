-- =============================================================================
-- reports.reporter_kind: a paid tester's report is not an end user's
--
-- Owner's console audit (2026-12-16): paid testers (Mushi Bounties) are not the app's users.
-- Their reports came in through the widget as 'end_user' and counted as "Your users" on Home,
-- in promise health and in the north-star baseline. They now get their own kind, 'tester', and
-- their own colour in the console.
--
-- The rule (_shared/reporter-kind.ts rule 7): a report the source rules call 'end_user' is
-- 'tester' when reports.tester_id is set. It is checked before the team check (rule 6):
-- tester_id is set by the server when a tester's submission is ingested (api/helpers.ts
-- ingestReport), while reporter_user_id is only what the SDK claims.
--
-- What changes:
--   reports_reporter_kind_check  allows 'tester'.
--   reports_reporter_kind_fill   on insert, an 'end_user' row with tester_id is 'tester' (before
--                                the team check); on an update that sets tester_id, an
--                                'end_user' row becomes 'tester'. It never turns any other kind
--                                into another, and a kind stays when tester_id is later cleared
--                                (ON DELETE SET NULL when a tester's data is deleted).
--   the trigger                  also fires on UPDATE OF tester_id.
--   existing rows                'end_user' rows with tester_id are recomputed to 'tester': a
--                                derived column, idempotent. Expected on the hosted project
--                                2026-12-16: 0 rows (no report has tester_id). updated_at is
--                                left as it was.
--
-- ROLLBACK (stored 'tester' kinds must go first, or the old check refuses them):
--   update public.reports set reporter_kind = 'end_user' where reporter_kind = 'tester';
--   alter table public.reports drop constraint reports_reporter_kind_check;
--   alter table public.reports add constraint reports_reporter_kind_check
--     check (reporter_kind is null or reporter_kind in ('end_user', 'operator', 'agent', 'machine'));
--   -- then re-run the function and trigger from 20261216200000.
--
-- Verify after apply:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'reports_reporter_kind_check';
--     -- ... 'tester' ...
--   select pg_get_triggerdef(oid) from pg_trigger where tgname = 'reports_reporter_kind_fill';
--     -- BEFORE INSERT OR UPDATE OF reporter_user_id, end_user_id, tester_id
--   select count(*) from public.reports where reporter_kind = 'end_user' and tester_id is not null;  -- 0
-- =============================================================================

-- NOT VALID, then VALIDATE: the scan of existing rows runs under a lock that lets reads and
-- writes go on (every stored kind is one of the old four, all still allowed).
alter table public.reports drop constraint if exists reports_reporter_kind_check;
alter table public.reports
  add constraint reports_reporter_kind_check
  check (reporter_kind is null or reporter_kind in ('end_user', 'operator', 'tester', 'agent', 'machine')) not valid;
alter table public.reports validate constraint reports_reporter_kind_check;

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
      if new.reporter_kind = 'end_user' and new.tester_id is not null then
        new.reporter_kind := 'tester';
      elsif new.reporter_kind = 'end_user'
         and public.report_reporter_on_team(new.project_id, new.reporter_user_id, new.end_user_id) then
        new.reporter_kind := 'operator';
      end if;
    end if;
    return new;
  end if;
  -- UPDATE OF tester_id: the report was linked to a paid tester after insert.
  if new.reporter_kind = 'end_user'
     and new.tester_id is not null
     and new.tester_id is distinct from old.tester_id then
    new.reporter_kind := 'tester';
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
  before insert or update of reporter_user_id, end_user_id, tester_id on public.reports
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
     set reporter_kind = 'tester'
   where r.reporter_kind = 'end_user'
     and r.tester_id is not null;
  foreach stamp in array stamps loop
    execute format('alter table public.reports enable trigger %I', stamp);
  end loop;
end $$;

comment on column public.reports.reporter_kind is
  'Who wrote the report: end_user, operator (a team member), tester (a paid tester), agent or '
  'machine. Filled on insert by reports_reporter_kind_fill (rules: _shared/reporter-kind.ts); a '
  'report linked to a paid tester (tester_id) is tester (20261218120000); a member of the '
  'project''s organization (reporter_user_id, or a JWT-verified end user''s jwt_subject) is '
  'operator, never end_user (20261216200000).';
