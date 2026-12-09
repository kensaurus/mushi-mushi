-- =============================================================================
-- Migration: 20261216123700_report_acceptance_checks
-- Purpose:   Delegated decision D20, as changed by the owner's reviewer
--            (2026-12-09): an acceptance check made from a report's acceptance
--            criteria at triage counts for E4 (ADR 0139) only when it ran and
--            FAILED before the fix went live, then passed after. A check that
--            passed first could not tell the bug from the fix (a falsifiable
--            check, Peirce).
--
--   qa_stories.acceptance_check        true on a check made from the report's
--                                      criteria (test-gen-from-report, mode
--                                      acceptance). One per report.
--   qa_stories.acceptance_criteria     the criteria it checks (jsonb array of text).
--   qa_stories.acceptance_baseline_*   its first result from a cloud runner
--                                      (passed or failed), stamped once by the
--                                      trigger below. error, timeout and skipped
--                                      runs are not results: the check could not
--                                      run, so the next run is still the first.
--   qa_stories.acceptance_script_at    when its script, address or runner last
--                                      changed. A change clears the first result:
--                                      a new check needs a new failing run, or a
--                                      check that failed could be swapped for one
--                                      that always passes.
--   qa_stories.acceptance_approved_by/_at
--                                      the person who approved the check, and when
--                                      (the bug page's Make or Approve; the lead's
--                                      decision 2026-12-09). A check triage made in
--                                      auto mode runs and shows its results, but
--                                      counts for E4 only once a person approved it.
--                                      A script change clears the approval too: the
--                                      person approved the check as it was. No FK:
--                                      the audit log keeps who, as for audit actors.
--   project_settings.acceptance_check_mode
--                                      off (default): only the console's "Make an
--                                      acceptance check". review / auto: triage
--                                      makes one for a report that has criteria,
--                                      waiting for approval or approved at once.
--
-- Additive: new nullable columns, a default-false flag, a partial unique index,
-- one check constraint widened and two triggers. Nothing existing changes
-- meaning; stories without the flag keep the older E4 rule.
--
-- Verify:
--   select column_name from information_schema.columns where table_name = 'qa_stories' and column_name like 'acceptance%';
--     -- acceptance_approved_at, acceptance_approved_by, acceptance_baseline_at, acceptance_baseline_run_id,
--     -- acceptance_baseline_status, acceptance_check, acceptance_criteria, acceptance_script_at
--   select tgname from pg_trigger where tgname in ('qa_story_runs_acceptance_baseline', 'qa_stories_acceptance_script_changed');
--   select acceptance_check_mode from public.project_settings limit 1;  -- 'off'
--
-- Rollback (drops only what this file made):
--   drop trigger if exists qa_story_runs_acceptance_baseline on public.qa_story_runs;
--   drop trigger if exists qa_stories_acceptance_script_changed on public.qa_stories;
--   drop function if exists public.qa_story_stamp_acceptance_baseline();
--   drop function if exists public.qa_story_acceptance_script_changed();
--   drop index if exists public.qa_stories_one_acceptance_check_per_report;
--   alter table public.qa_stories drop column if exists acceptance_check, drop column if exists acceptance_criteria,
--     drop column if exists acceptance_baseline_run_id, drop column if exists acceptance_baseline_status,
--     drop column if exists acceptance_baseline_at, drop column if exists acceptance_script_at,
--     drop column if exists acceptance_approved_by, drop column if exists acceptance_approved_at;
--   alter table public.project_settings drop column if exists acceptance_check_mode;
-- =============================================================================

alter table public.qa_stories
  add column if not exists acceptance_check boolean not null default false,
  add column if not exists acceptance_criteria jsonb
    check (acceptance_criteria is null or (jsonb_typeof(acceptance_criteria) = 'array' and jsonb_array_length(acceptance_criteria) <= 12)),
  add column if not exists acceptance_baseline_run_id uuid references public.qa_story_runs(id) on delete set null,
  add column if not exists acceptance_baseline_status text
    check (acceptance_baseline_status is null or acceptance_baseline_status in ('passed', 'failed')),
  add column if not exists acceptance_baseline_at timestamptz,
  add column if not exists acceptance_script_at timestamptz,
  add column if not exists acceptance_approved_by uuid,
  add column if not exists acceptance_approved_at timestamptz;

comment on column public.qa_stories.acceptance_check is
  'D20: an acceptance check made from origin_report_id''s acceptance criteria. Counts for E4 only when acceptance_baseline_status = failed before the fix''s live_at.';
comment on column public.qa_stories.acceptance_approved_at is
  'D20: when a person approved this acceptance check. Without it the check never counts for E4 (a check triage made on its own). Cleared when its script, address or runner changes.';
comment on column public.qa_stories.acceptance_baseline_status is
  'The check''s first result from a cloud runner (passed or failed), stamped once by qa_story_stamp_acceptance_baseline; cleared when its script, address or runner changes.';

-- One acceptance check per report: a second triage pass (re-classification) cannot make another.
create unique index if not exists qa_stories_one_acceptance_check_per_report
  on public.qa_stories (origin_report_id)
  where acceptance_check and origin_report_id is not null;

-- The source list is unchanged: an acceptance check is a test made from a report.
-- (qa_stories_source_check already allows 'test_gen_from_report'.)

alter table public.project_settings
  add column if not exists acceptance_check_mode text not null default 'off'
    check (acceptance_check_mode in ('off', 'review', 'auto'));

comment on column public.project_settings.acceptance_check_mode is
  'D20: off = acceptance checks only from the console; review = triage makes one for a report with acceptance criteria, waiting for approval; auto = approved and run at once.';

-- The first result: the first passed or failed run from a cloud runner, started after the
-- script last changed. SECURITY DEFINER so a run written by any role stamps its story.
create or replace function public.qa_story_stamp_acceptance_baseline()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status not in ('passed', 'failed') or new.finished_at is null then
    return new;
  end if;
  if coalesce(new.provider, '') not in ('browserbase', 'firecrawl_actions') then
    return new;
  end if;
  update public.qa_stories s
     set acceptance_baseline_run_id = new.id,
         acceptance_baseline_status = new.status,
         acceptance_baseline_at = new.finished_at
   where s.id = new.story_id
     and s.acceptance_check
     and s.acceptance_baseline_status is null
     and (s.acceptance_script_at is null or coalesce(new.started_at, new.created_at) >= s.acceptance_script_at);
  return new;
end;
$$;

revoke all on function public.qa_story_stamp_acceptance_baseline() from public, anon, authenticated;

drop trigger if exists qa_story_runs_acceptance_baseline on public.qa_story_runs;
create trigger qa_story_runs_acceptance_baseline
  after insert or update of status, finished_at on public.qa_story_runs
  for each row execute function public.qa_story_stamp_acceptance_baseline();

-- A changed script, address or runner is a new check: its first result and its approval start over.
create or replace function public.qa_story_acceptance_script_changed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.acceptance_check then
    new.acceptance_baseline_run_id := null;
    new.acceptance_baseline_status := null;
    new.acceptance_baseline_at := null;
    new.acceptance_script_at := now();
    new.acceptance_approved_by := null;
    new.acceptance_approved_at := null;
  end if;
  return new;
end;
$$;

revoke all on function public.qa_story_acceptance_script_changed() from public, anon, authenticated;

drop trigger if exists qa_stories_acceptance_script_changed on public.qa_stories;
create trigger qa_stories_acceptance_script_changed
  before update of script, target_url, browser_provider on public.qa_stories
  for each row
  when (old.script is distinct from new.script
     or old.target_url is distinct from new.target_url
     or old.browser_provider is distinct from new.browser_provider)
  execute function public.qa_story_acceptance_script_changed();
