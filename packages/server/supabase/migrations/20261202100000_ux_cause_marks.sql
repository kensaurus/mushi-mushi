-- =============================================================================
-- Screens: your verdict on a finding, remembered across checks (owner's
-- re-check of 1 Dec 2026, R5 and R6). Additive only.
--
-- A finding on Screens had nowhere to go: the only action was "Open the
-- picture in a new tab". Now each cause takes a verdict:
--   - confirmed: the problem is real;
--   - not_a_problem, with a reason (capture_fault, by_design, wrong,
--     already_fixed, other) and an optional note;
--   - bug: it was made into a bug report (report_id).
--
-- One row per (app, cause key). A cause key is the scorecard's pattern key
-- (`ux:<dimension>:<slug>`). The group route offers these keys to the
-- grouping as keys to reuse, so the same cause on a later check keeps its
-- key; a check read later also matches a reworded key in the same dimension
-- (ux-cause-marks.ts). A "not a problem" cause is then shown greyed as
-- "marked not a problem on <date>" and is not counted.
--
-- The accuracy beside the typical score is confirmed (with bug) divided by
-- confirmed plus not a problem, shown after 20 marks.
--
-- Server-only, like the scorecard's other tables: the console reads and
-- writes through PUT/DELETE /v1/admin/projects/:pid/ux-scorecard-marks and the
-- scorecard GET, which check membership (viewers cannot mark). Idempotent.
-- =============================================================================

create table if not exists public.ux_cause_marks (
  project_id uuid not null references public.projects(id) on delete cascade,
  pattern_key text not null check (char_length(pattern_key) between 4 and 400 and pattern_key ~ '^ux:[a-z]+:'),
  dimension text not null check (char_length(dimension) between 1 and 40),
  title text not null check (char_length(title) between 1 and 300),
  verdict text not null check (verdict in ('confirmed', 'not_a_problem', 'bug')),
  reason text check (reason in ('capture_fault', 'by_design', 'wrong', 'already_fixed', 'other')),
  note text check (note is null or char_length(note) <= 500),
  report_id uuid references public.reports(id) on delete set null,
  -- Where it was marked: the check and the screen, for the address that opens it again.
  local_run_id text check (local_run_id is null or char_length(local_run_id) <= 40),
  screen_key text check (screen_key is null or char_length(screen_key) <= 500),
  marked_by uuid references auth.users(id) on delete set null,
  marked_at timestamptz not null default now(),
  primary key (project_id, pattern_key),
  constraint ux_cause_marks_reason_needed check ((verdict = 'not_a_problem') = (reason is not null))
);

comment on table public.ux_cause_marks is
  'Screens: a verdict per (app, cause key), kept across checks. not_a_problem needs a reason (capture_fault, by_design, wrong, already_fixed, other); bug keeps the report it was made into. Read and written only by the scorecard routes. Owner re-check 2026-12-01 (R5, R6).';

create index if not exists ux_cause_marks_project_marked_idx on public.ux_cause_marks (project_id, marked_at desc);

alter table public.ux_cause_marks enable row level security;
revoke all on table public.ux_cause_marks from anon, authenticated;
grant all on table public.ux_cause_marks to service_role;
