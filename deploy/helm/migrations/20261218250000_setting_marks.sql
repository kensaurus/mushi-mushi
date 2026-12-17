-- =============================================================================
-- Migration: 20261218250000_setting_marks
-- Purpose:   Who set each setting that binds Mushi Mushi's agents, when, and whether
--            a person proved it was them (ADR 0144, Proposed). Additive only.
--
--   setting_marks            the latest save of each such setting, per app or per
--                            person. `proof_id` is the authenticator check the save was
--                            bound to; null reads "not verified". A setting saved before
--                            this has no row, which reads the same. Service role only.
--   decision_confirmations   a delegated decision (docs/experience/delegated-decisions.md)
--                            the owner confirmed in the console with that check. Without a
--                            row it reads "recorded by the lead, not verified". Service
--                            role only.
--
-- Rollback:
--   drop table if exists public.setting_marks;
--   drop table if exists public.decision_confirmations;
-- =============================================================================
set lock_timeout = '3s';

create table if not exists public.setting_marks (
  scope text not null check (scope in ('project', 'user')),
  scope_id uuid not null,
  key text not null check (char_length(key) between 1 and 60),
  from_value jsonb,
  to_value jsonb,
  set_by uuid references auth.users (id) on delete set null,
  by_agent boolean not null default false,
  set_at timestamptz not null default now(),
  proof_id uuid references public.person_proofs (id) on delete set null,
  primary key (scope, scope_id, key),
  -- An agent's account never proves a person.
  constraint setting_marks_agent_no_proof check (not (by_agent and proof_id is not null))
);
create index if not exists setting_marks_proof on public.setting_marks (proof_id) where proof_id is not null;
create index if not exists setting_marks_set_by on public.setting_marks (set_by) where set_by is not null;
alter table public.setting_marks enable row level security;
revoke all on public.setting_marks from anon, authenticated;
comment on table public.setting_marks is
  'Who last set each setting that binds agents, when, and the person proof it was bound to. Service role only.';

create table if not exists public.decision_confirmations (
  decision_id text not null check (decision_id ~ '^D[0-9]{1,3}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  proof_id uuid not null references public.person_proofs (id) on delete cascade,
  confirmed_at timestamptz not null default now(),
  primary key (decision_id, user_id)
);
create index if not exists decision_confirmations_user on public.decision_confirmations (user_id);
create index if not exists decision_confirmations_proof on public.decision_confirmations (proof_id);
alter table public.decision_confirmations enable row level security;
revoke all on public.decision_confirmations from anon, authenticated;
comment on table public.decision_confirmations is
  'Delegated decisions a person confirmed in the console with an authenticator check. Service role only.';
