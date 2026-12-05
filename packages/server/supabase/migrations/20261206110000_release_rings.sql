-- =============================================================================
-- Release rings for hosted behaviour (ADR 0122)
--
-- Every merge to master changed Mushi's behaviour for every hosted app at once.
-- A change to how Mushi dispatches, holds, merges or reverts fixes, or to what
-- the SDK config tells installed widgets, now ships behind a named flag
-- (_shared/rollout-flags.ts) that reaches ring 0 first: apps whose owner chose
-- "Get Mushi changes first" in the console. After a soak with no red signal,
-- a reviewed PR moves the flag to everyone, and the flag is removed by its
-- remove-by date (CI fails on an overdue flag: scripts/check-ring-flags.mjs).
--
-- project_settings.release_ring: 1 (everyone, the default) or 0 (early).
--   No existing app changes ring here; joining ring 0 is the owner's choice.
-- release_flags: the operator's override of a flag's stage (no row = the stage
--   in code). Lets the operator pull a flag back to "off" without a deploy.
--
-- Additive. Down-path: drop table public.release_flags;
--   alter table public.project_settings drop column release_ring;
-- =============================================================================

alter table public.project_settings
  add column if not exists release_ring smallint not null default 1;

alter table public.project_settings drop constraint if exists project_settings_release_ring;
alter table public.project_settings
  add constraint project_settings_release_ring check (release_ring in (0, 1));

comment on column public.project_settings.release_ring is
  'ADR 0122: 0 = this app gets Mushi behaviour changes first (early access, the owner''s choice); 1 = everyone (default).';

create table if not exists public.release_flags (
  name text primary key check (name ~ '^[a-z][a-z0-9_]{2,59}$'),
  stage text not null check (stage in ('off', 'ring0', 'everyone')),
  reason text not null check (char_length(btrim(reason)) between 5 and 500),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

alter table public.release_flags enable row level security;
revoke all on public.release_flags from anon, authenticated;

comment on table public.release_flags is
  'ADR 0122: the operator''s override of a release flag''s stage (off, ring0, everyone). No row = the stage in _shared/rollout-flags.ts.';
