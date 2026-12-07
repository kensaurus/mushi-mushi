-- =============================================================================
-- Migration: 20261212300400_fix_change_requests
-- Purpose:   "Ask for changes" that continues the pull request (MB-007, ADR
--            0111 section 11 as amended). One row per ask: what a person wrote
--            about a fix's open pull request, who works on it, and how it
--            ended. A table of its own: fix_review_followups rows are AI review
--            rounds (counted against two per PR) and only model Cursor runs.
--
--   fix_change_requests                   the asks
--   fix_change_request_reports            every report of the fix an ask is about
--   project_settings.cursor_fallback_model  the model for the one retry after a
--                                         Cursor run failed with no message
--   work_hosts.takes + 'continue_pr'      the daemon can continue a pull request
--                                         and passes on up to 8,000 characters
--
-- People's text: the service role only, and the console reads it through the
-- API. Deleting the project or the fix deletes the ask. Deleting any linked
-- report (erase_subject, report retention) erases its words; an active ask keeps
-- a row without them, so its pull request stays held. A legal hold on the app
-- keeps the words until it ends. They are in the subject export
-- (exportSubjectData) and deleted after 400 days (retention-sweep).
--
-- DEPLOY ORDER: apply this first, then the code. Code that runs without the
-- table merges as before and answers "Ask for changes" with this migration's
-- number. Any other failed read of the table makes merges wait.
--
-- ADDITIVE: two tables, one nullable column, one more allowed value, and a
-- BEFORE DELETE trigger on reports (one index lookup per deleted report). Code that
-- reads the table treats "missing" as no asks.
--
-- Verify:
--   select count(*) from public.fix_change_requests;   -- 0 right after apply
--   select has_table_privilege('authenticated', 'public.fix_change_requests', 'select');  -- false
--
-- Rollback: revert the code first; the table can stay. The old code does not
--   read it, so a pull request with an active ask can merge and close again at
--   once. An agent that is still running is no longer watched and may still push
--   to its pull request, where the AI review sees the new commit as usual. Asks
--   left active are closed as "needs you" when the new code returns, and stop
--   holding a pull request 14 hours after they were made in any case.
--   Then, only if it has to go:
--   drop trigger if exists fix_change_requests_on_report_delete on public.reports;
--   drop function if exists public.fix_change_requests_on_report_delete();
--   drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text);
--   drop table if exists public.fix_change_request_reports, public.fix_change_requests;
--   alter table public.project_settings drop column if exists cursor_fallback_model;
--   and the previous work_hosts_takes_check (20261205951700) once no host sends continue_pr.
-- =============================================================================

-- The foreign keys and the trigger lock reports, projects, fix_attempts and others
-- against writes until this commits. Fail and try again instead of queueing every
-- new report behind it. Plain SET: it holds in one transaction (db push, the API)
-- and statement by statement (psql).
set lock_timeout = '5s';

create table if not exists public.fix_change_requests (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  -- Null once the fix went because its report was deleted while the ask was
  -- active (or on a legal hold): the row stays, so the pull request stays held.
  fix_attempt_id   uuid references public.fix_attempts(id) on delete cascade,
  -- The fix's id, kept after the fix is gone.
  fix_id           uuid not null,
  -- The fix's lead report, cleared by the trigger below. No foreign key on purpose: one transaction
  -- that deletes two linked reports updates this row twice, and Postgres would then check it against
  -- a report that is already gone. fix_change_request_reports has the real links.
  report_id        uuid,
  report_count     integer not null default 1 check (report_count > 0),
  -- Lower case: a merge finds the ask by it when the fix is gone.
  pr_url           text not null check (char_length(pr_url) <= 500 and pr_url = lower(pr_url)),
  -- The person's words; null once erased.
  body             text check (body is null or char_length(body) between 1 and 8000),
  text_erased_at   timestamptz,
  -- A linked report went while the app was on a legal hold: retention-sweep erases the text once the hold ends.
  erase_due        boolean not null default false,
  asked_by         uuid references auth.users(id) on delete set null,
  runner           text not null check (runner in ('cursor_cloud', 'worker', 'builtin')),
  lane_id          uuid references public.work_lanes(id) on delete set null,
  status           text not null default 'queued' check (status in ('queued', 'dispatched', 'running', 'completed', 'needs_person')),
  -- Why it waits, or why a person has to decide.
  reason           text check (reason is null or char_length(reason) <= 1000),
  head_sha_before  text not null,
  head_sha_after   text,
  model            text,
  -- The model of the run that failed, once the one retry on another model started.
  failed_model     text,
  retried          boolean not null default false,
  cursor_agent_id  text,
  cursor_run_id    text,
  cursor_agent_url text,
  key_id           uuid references public.byok_keys(id) on delete set null,
  key_kind         text check (key_kind is null or key_kind in ('pool', 'legacy')),
  run_id           uuid,
  claimed_at       timestamptz,
  dispatched_at    timestamptz,
  finished_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on table public.fix_change_requests is
  'Ask for changes (MB-007): what a person asked to change in a fix''s open pull request, continued on its own branch. While one is active, at most 14 hours, Mushi neither closes nor merges that pull request. Service role only.';

create table if not exists public.fix_change_request_reports (
  request_id  uuid not null references public.fix_change_requests(id) on delete cascade,
  report_id   uuid not null references public.reports(id) on delete cascade,
  primary key (request_id, report_id)
);
create index if not exists idx_fix_change_request_reports_report
  on public.fix_change_request_reports (report_id);
comment on table public.fix_change_request_reports is
  'Every report of the fix an ask for changes is about. Deleting any of them erases the ask''s text (fix_change_requests_on_report_delete). Service role only.';

-- One ask at a time per pull request: by its address, because a detached ask has no
-- fix and two fixes can share a pull request. A merge looks an ask up by it too.
create unique index if not exists uq_fix_change_requests_active
  on public.fix_change_requests (pr_url)
  where status in ('queued', 'dispatched', 'running');
create index if not exists idx_fix_change_requests_attempt
  on public.fix_change_requests (fix_attempt_id, created_at desc);
create index if not exists idx_fix_change_requests_report
  on public.fix_change_requests (report_id);
create index if not exists idx_fix_change_requests_project
  on public.fix_change_requests (project_id, dispatched_at);

alter table public.fix_change_requests enable row level security;
alter table public.fix_change_request_reports enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fix_change_requests' and policyname = 'fix_change_requests_service') then
    create policy fix_change_requests_service on public.fix_change_requests for all to service_role using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fix_change_request_reports' and policyname = 'fix_change_request_reports_service') then
    create policy fix_change_request_reports_service on public.fix_change_request_reports for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.fix_change_requests from anon, authenticated;
revoke all on table public.fix_change_request_reports from anon, authenticated;
grant all on table public.fix_change_requests, public.fix_change_request_reports to service_role;

-- A report is about to go (subject erasure, report retention, a person). Its
-- fix goes with it (fix_attempts.report_id cascades), and that would take the
-- ask, and the hold on the pull request, while an agent may still be pushing.
--   1. Erase the words of every ask linked to this report. On a legal hold keep
--      them and mark them due.
--   2. Detach an active ask (any ask, on a legal hold) from a fix that is about
--      to go, so its row stays. A finished ask goes with its fix.
-- Deleting the fix itself, or the project, still removes everything.
create or replace function public.fix_change_requests_on_report_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_hold boolean;
begin
  if (not exists (select 1 from public.fix_change_request_reports l where l.report_id = old.id)
      and not exists (select 1 from public.fix_change_requests a where a.report_id = old.id))
     -- The whole project is going: its own cascade removes the asks.
     or not exists (select 1 from public.projects p where p.id = old.project_id) then
    return old;
  end if;
  select coalesce(bool_or(p.legal_hold), false) into v_hold
    from public.project_retention_policies p
   where p.project_id = old.project_id;
  update public.fix_change_requests a
     set body = case when v_hold then a.body end,
         reason = case when v_hold then a.reason end,
         text_erased_at = case when v_hold then a.text_erased_at else coalesce(a.text_erased_at, now()) end,
         erase_due = a.erase_due or v_hold,
         report_id = nullif(a.report_id, old.id),
         fix_attempt_id = case
           when (v_hold or a.status in ('queued', 'dispatched', 'running'))
                and exists (select 1 from public.fix_attempts f where f.id = a.fix_attempt_id and f.report_id = old.id)
             then null
           else a.fix_attempt_id end,
         updated_at = now()
   where a.report_id = old.id
      or a.id in (select l.request_id from public.fix_change_request_reports l where l.report_id = old.id);
  return old;
end;
$fn$;
revoke all on function public.fix_change_requests_on_report_delete() from public, anon, authenticated;

drop trigger if exists fix_change_requests_on_report_delete on public.reports;
create trigger fix_change_requests_on_report_delete
  before delete on public.reports
  for each row execute function public.fix_change_requests_on_report_delete();

-- The only way to make an ask: the row and its links together, so a report deleted
-- meanwhile either stops it here or is seen by the trigger above. An ask past its
-- 14 hours (person-changes.ts ASK_MAX_AGE_MS) is closed first, so a dead row never
-- blocks its pull request. Another active one: unique_violation.
create or replace function public.create_fix_change_request(
  p_project_id uuid,
  p_fix_id     uuid,
  p_report_ids uuid[],
  p_pr_url     text,
  p_body       text,
  p_asked_by   uuid,
  p_runner     text,
  p_head_sha   text,
  p_lane_id    uuid default null,
  p_key_id     uuid default null,
  p_key_kind   text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_url   text := lower(rtrim(btrim(p_pr_url), '/'));
  v_count integer;
  v_id    uuid;
begin
  select count(distinct x) into v_count from unnest(p_report_ids) x;
  if v_count = 0 then
    raise exception 'an ask needs at least one report' using errcode = '22023';
  end if;
  if not exists (select 1 from public.fix_attempts f where f.id = p_fix_id and f.project_id = p_project_id)
     or (select count(*) from public.reports r where r.id = any(p_report_ids) and r.project_id = p_project_id) <> v_count then
    raise exception 'the fix or a report is not in this project' using errcode = '23503';
  end if;

  update public.fix_change_requests
     set status = 'needs_person', reason = 'The changes were not finished in time.', finished_at = now(), updated_at = now()
   where pr_url = v_url
     and status in ('queued', 'dispatched', 'running')
     and created_at <= now() - interval '14 hours';

  insert into public.fix_change_requests
    (project_id, fix_attempt_id, fix_id, report_id, report_count, pr_url, body, asked_by, runner, lane_id, head_sha_before, key_id, key_kind)
  values
    (p_project_id, p_fix_id, p_fix_id, p_report_ids[1], v_count, v_url, p_body, p_asked_by, p_runner, p_lane_id, p_head_sha, p_key_id, p_key_kind)
  returning id into v_id;
  insert into public.fix_change_request_reports (request_id, report_id)
  select distinct v_id, x from unnest(p_report_ids) x;
  return v_id;
end;
$fn$;
revoke all on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text) to service_role;

alter table public.project_settings add column if not exists cursor_fallback_model text;
comment on column public.project_settings.cursor_fallback_model is
  'Cursor model for the one retry when a run on an ask for changes fails with no message. Null: the team''s review escalation model, else no retry.';

alter table public.work_hosts drop constraint if exists work_hosts_takes_check;
alter table public.work_hosts
  add constraint work_hosts_takes_check
    check (takes <@ array['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch', 'person_answer', 'local_infer', 'continue_pr']::text[]);

reset lock_timeout;
