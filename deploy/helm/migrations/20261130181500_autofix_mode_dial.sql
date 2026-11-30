-- ============================================================================
-- 20261130181500_autofix_mode_dial
--
-- ADDITIVE. Safe to apply before or after deploying fix-worker and api: both
-- fall back to autofix_enabled while autofix_mode is missing, and the
-- superseded_by write is best effort.
--
-- 1. The autonomy dial (ADR 0075 §5, _shared/autofix-mode.ts):
--      diagnose_only  explain bugs, never draft a fix
--      on_request     draft a fix when a person asks
--      confident      also draft fixes on its own, for confident diagnoses
--    autofix_enabled stays and is written with it (enabled = mode is not
--    diagnose_only), so every reader of autofix_enabled keeps working.
--
--    NEW projects start at diagnose_only: the DEFAULT is set AFTER the
--    column is added, so existing rows keep NULL. NULL means "from before the
--    dial": the code reads autofix_enabled (true -> confident, false ->
--    diagnose_only), so existing projects keep their behaviour. No existing
--    row is updated.
--
-- 2. fix_attempts.superseded_by: when a retry pushes a new commit to the
--    bug's open PR, the PR moves to the retry (pr_url is unique) and the
--    older attempt records which attempt took it over
--    (_shared/fix-pr-reuse.ts transferFixPr).
--
-- Verify after apply:
--   select column_default from information_schema.columns
--    where table_schema = 'public' and table_name = 'project_settings'
--      and column_name = 'autofix_mode';                     -- 'diagnose_only'::text
--   select count(*) from public.project_settings
--    where autofix_mode is not null;                         -- 0 right after apply
--   select count(*) from information_schema.columns
--    where table_name = 'fix_attempts' and column_name = 'superseded_by';  -- 1
-- ============================================================================

alter table public.project_settings
  add column if not exists autofix_mode text;

alter table public.project_settings
  alter column autofix_mode set default 'diagnose_only';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_settings_autofix_mode_check') then
    alter table public.project_settings add constraint project_settings_autofix_mode_check
      check (autofix_mode is null or autofix_mode in ('diagnose_only', 'on_request', 'confident'));
  end if;
end $$;

comment on column public.project_settings.autofix_mode is
  'Autonomy dial (ADR 0075): diagnose_only | on_request | confident. Written with autofix_enabled. NULL = from before the dial, read from autofix_enabled. New rows default to diagnose_only.';

alter table public.fix_attempts
  add column if not exists superseded_by uuid references public.fix_attempts(id) on delete set null;

-- The foreign key gets its index (Supabase advisor 0001_unindexed_foreign_keys).
create index if not exists idx_fix_attempts_superseded_by
  on public.fix_attempts (superseded_by) where superseded_by is not null;

comment on column public.fix_attempts.superseded_by is
  'The later attempt that pushed to this attempt''s pull request and took it over (one PR per bug, ADR 0075). pr_url is cleared here when that happens.';

notify pgrst, 'reload schema';
