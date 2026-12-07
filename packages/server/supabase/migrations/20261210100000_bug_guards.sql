-- =============================================================================
-- Migration: 20261210100000_bug_guards
-- Purpose:   ADR 0129 (bug guards). One row per test that Mushi saw fail on a
--            bug's code and pass on its fix's code, bound to the report it
--            guards. Written by the service role when a fix ships
--            (finalizeFixMerge, flag bug_guard_registry); read by Mushi check's
--            `guards` item, the quality gate's `guard` check, recurrence
--            linking and the console. The proof record is the source of truth:
--            a `mushi-report:` marker in the code is only a pointer.
--
-- Additive: one new table, its indexes and policies. Nothing existing changes.
--
-- Verify:
--   select count(*) from public.bug_guards;                       -- 0 right after apply
--   select policyname from pg_policies where tablename = 'bug_guards';
--     -- bug_guards_member_select, bug_guards_service_write
--
-- Rollback (drops only what this file made; no other table reads it):
--   drop table if exists public.bug_guards;
-- =============================================================================

create table if not exists public.bug_guards (
  id               uuid primary key default gen_random_uuid(),
  project_id       uuid not null references public.projects(id) on delete cascade,
  report_id        uuid not null references public.reports(id) on delete cascade,
  fix_attempt_id   uuid references public.fix_attempts(id) on delete set null,
  -- lowercased owner/name, as fix_merge_gates.repo.
  repo             text not null check (repo = lower(repo) and char_length(repo) between 3 and 200),
  test_path        text not null check (char_length(test_path) between 1 and 500),
  -- '' when the proof named files only (verify result schema 1); a name when a runner reported one.
  test_name        text not null default '' check (char_length(test_name) <= 500),
  source           text not null check (source in ('ci_verify', 'local_red_green', 'retro_verify', 'backfill')),
  proof_head_sha   text not null check (char_length(proof_head_sha) between 7 and 64),
  proof_base_sha   text check (proof_base_sha is null or char_length(proof_base_sha) between 7 and 64),
  -- True when the base run was judged to fail on an assertion (verify.mjs judgeBaseRun);
  -- false = proven by exit code only, shown as such.
  reason_checked   boolean not null default false,
  state            text not null default 'active' check (state in ('active', 'lax_suspect', 'retired')),
  retired_at       timestamptz,
  retired_reason   text check (retired_reason is null or char_length(retired_reason) <= 500),
  retired_by_pr    integer check (retired_by_pr is null or retired_by_pr > 0),
  -- Set when the bug came back while this guard still existed (recurrence linking).
  lax_at           timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint bug_guards_retired_has_reason check (state <> 'retired' or (retired_at is not null and retired_reason is not null)),
  constraint bug_guards_once unique (project_id, repo, test_path, test_name, report_id)
);

comment on table public.bug_guards is
  'Bug guards (ADR 0129): a test proven fail-to-pass for one fixed report. Written by the service role when a fix ships; protected by Mushi check''s guards item; marked lax_suspect when the bug comes back while the guard exists; retired with a reason, never deleted.';

-- Mushi check intersects a pull request's files with the repo's live guards.
create index if not exists idx_bug_guards_repo_live
  on public.bug_guards (project_id, repo, test_path)
  where state <> 'retired';
create index if not exists idx_bug_guards_report
  on public.bug_guards (report_id);
create index if not exists idx_bug_guards_project_created
  on public.bug_guards (project_id, created_at desc);

alter table public.bug_guards enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'bug_guards' and policyname = 'bug_guards_member_select') then
    -- The pr_checks rule (20261205300000): project members read, through the org-aware helper.
    create policy bug_guards_member_select on public.bug_guards for select to authenticated
      using ((select private.is_project_member(project_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'bug_guards' and policyname = 'bug_guards_service_write') then
    create policy bug_guards_service_write on public.bug_guards for all to service_role using (true) with check (true);
  end if;
end $$;

revoke all on table public.bug_guards from anon;
revoke insert, update, delete, truncate on table public.bug_guards from authenticated;
grant select on table public.bug_guards to authenticated;
