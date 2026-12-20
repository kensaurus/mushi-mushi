-- =============================================================================
-- Migration: 20261218100000_attention_budget
-- Purpose:   Supervision debt and the attention budget (owner's console audit,
--            2026-12-16). Additive only.
--
--   owner_attention_budgets   one row per person: the minutes a week they can
--                             read fixes that need them, set by them in the
--                             console (Promises). Null or no row: not set, and
--                             nothing waits. Service role only (the API checks
--                             who is asking).
--   attention_waits           one row per report whose automatic fix waited for
--                             the owner's time (release flag attention_budget):
--                             upserted on each wait, deleted when the fix
--                             starts. Home shows those seen in the last day.
--                             Service role only.
-- =============================================================================

create table if not exists public.owner_attention_budgets (
  user_id uuid primary key references auth.users (id) on delete cascade,
  weekly_minutes integer,
  set_at timestamptz not null default now(),
  constraint owner_attention_budgets_minutes_range
    check (weekly_minutes is null or (weekly_minutes >= 15 and weekly_minutes <= 10080))
);

comment on table public.owner_attention_budgets is
  'Minutes a week a person can read fixes that need them (attention budget). Service role only.';

alter table public.owner_attention_budgets enable row level security;
revoke all on public.owner_attention_budgets from anon, authenticated;

create table if not exists public.attention_waits (
  project_id uuid not null references public.projects (id) on delete cascade,
  report_id uuid not null references public.reports (id) on delete cascade,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  primary key (project_id, report_id)
);

comment on table public.attention_waits is
  'Reports whose automatic fix waited for the owner''s weekly reading time. Service role only.';

create index if not exists attention_waits_project_last_at on public.attention_waits (project_id, last_at desc);

alter table public.attention_waits enable row level security;
revoke all on public.attention_waits from anon, authenticated;
