-- =============================================================================
-- Migration: 20261212200000_fix_change_requests
-- Purpose:   "Ask for changes" that continues the pull request (MB-007, ADR
--            0111 section 11 as amended). One row per ask: what a person wrote
--            about a fix's open pull request, who works on it, and how it
--            ended. A table of its own: fix_review_followups rows are AI review
--            rounds (counted against two per PR) and only model Cursor runs.
--
--   fix_change_requests                   the asks
--   project_settings.cursor_fallback_model  the model for the one retry after a
--                                         Cursor run failed with no message
--   work_hosts.takes + 'continue_pr'      the daemon can continue a pull request
--                                         and passes on up to 8,000 characters
--
-- People's text: the service role only, and the console reads it through the
-- API. It goes with its project, fix or report (so erase_subject and report
-- retention take it), is in the subject export (exportSubjectData), and is
-- deleted after 400 days (retention-sweep, as fix_events; a legal hold keeps it).
--
-- DEPLOY ORDER: apply this first, then the code. Code that runs without the
-- table merges as before and answers "Ask for changes" with this migration's
-- number. Any other failed read of the table makes merges wait.
--
-- ADDITIVE: one table, one nullable column, one more allowed value. Code that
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
--   Then, only if it has to go: drop table if exists public.fix_change_requests;
--   alter table public.project_settings drop column if exists cursor_fallback_model;
--   and the previous work_hosts_takes_check (20261205951700) once no host sends continue_pr.
-- =============================================================================

create table if not exists public.fix_change_requests (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  fix_attempt_id   uuid not null references public.fix_attempts(id) on delete cascade,
  report_id        uuid references public.reports(id) on delete cascade,
  pr_url           text not null check (char_length(pr_url) <= 500),
  body             text not null check (char_length(body) between 1 and 8000),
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

-- One ask at a time per pull request.
create unique index if not exists uq_fix_change_requests_active
  on public.fix_change_requests (fix_attempt_id)
  where status in ('queued', 'dispatched', 'running');
create index if not exists idx_fix_change_requests_attempt
  on public.fix_change_requests (fix_attempt_id, created_at desc);
create index if not exists idx_fix_change_requests_project
  on public.fix_change_requests (project_id, dispatched_at);

alter table public.fix_change_requests enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fix_change_requests' and policyname = 'fix_change_requests_service') then
    create policy fix_change_requests_service on public.fix_change_requests for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.fix_change_requests from anon, authenticated;
grant all on table public.fix_change_requests to service_role;

alter table public.project_settings add column if not exists cursor_fallback_model text;
comment on column public.project_settings.cursor_fallback_model is
  'Cursor model for the one retry when a run on an ask for changes fails with no message. Null: the team''s review escalation model, else no retry.';

alter table public.work_hosts drop constraint if exists work_hosts_takes_check;
alter table public.work_hosts
  add constraint work_hosts_takes_check
    check (takes <@ array['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch', 'person_answer', 'continue_pr']::text[]);
