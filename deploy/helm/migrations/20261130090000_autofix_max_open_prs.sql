-- ============================================================================
-- 20261130090000_autofix_max_open_prs
--
-- ADDITIVE. Safe to apply before or after deploying fix-worker and api: the
-- fix-worker falls back to the default of 5 while this column is missing.
--
-- Open-PR brake on automatic fixes (_shared/autofix-brakes.ts). Mushi stops
-- starting fixes on its own while this many of its fix PRs are open (not
-- merged, not closed). A fix a person starts is never stopped by it. In one
-- week of 2026-11 an owner had 73 fix PRs opened, 6 merged and 44 stuck.
--
-- Unlike 20261002140200 (which only set defaults for NEW projects), the
-- DEFAULT here also fills every existing row with 5, on purpose: the brake
-- protects existing projects too. NULL means no cap (Settings → General →
-- Spend limits, cleared).
--
-- Verify after apply:
--   select column_default, data_type from information_schema.columns
--    where table_schema = 'public' and table_name = 'project_settings'
--      and column_name = 'autofix_max_open_prs';            -- 5, integer
--   select count(*) filter (where autofix_max_open_prs is distinct from 5)
--     from public.project_settings;                         -- 0
-- ============================================================================

alter table public.project_settings
  add column if not exists autofix_max_open_prs integer default 5;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_settings_autofix_max_open_prs_check') then
    alter table public.project_settings add constraint project_settings_autofix_max_open_prs_check
      check (autofix_max_open_prs is null or autofix_max_open_prs between 1 and 1000);
  end if;
end $$;

comment on column public.project_settings.autofix_max_open_prs is
  'Open Mushi fix PRs (not merged, not closed) at which automatic fixes stop; manual fixes still run. NULL = no cap. Default 5.';

notify pgrst, 'reload schema';
