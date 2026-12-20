-- =============================================================================
-- Migration: 20261218110000_north_star_baseline
-- Purpose:   Whose voice the north-star numbers test (owner's console audit,
--            2026-12-16). Additive only.
--
--   owner_console_settings   one row per person: the app whose promise numbers
--                            stand for "your users" (baseline_project_id). Null
--                            or no row: worked out from data (the owner's app
--                            with the most reports from its users in 30 days).
--                            Service role only (the API checks who is asking).
-- =============================================================================

create table if not exists public.owner_console_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  baseline_project_id uuid references public.projects (id) on delete set null,
  set_at timestamptz not null default now()
);

comment on table public.owner_console_settings is
  'A person''s console choices, such as the north-star baseline app. Service role only.';

alter table public.owner_console_settings enable row level security;
revoke all on public.owner_console_settings from anon, authenticated;
