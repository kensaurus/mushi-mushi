-- Review r4 (2026-12-15), additive only.
--
-- P0-1: a verified "fine" on a high-risk held fix counts as a read only when the person opened its
-- diff first (a console view of a minute or more of that head, or a GitHub review). read_via says
-- how: 'console' or 'github_review' (read), 'not_required' (not high risk), 'none' (a high-risk
-- "fine" given without opening the diff: acknowledged, never a read). Rows from before stay null.
alter table public.fix_hold_decisions add column if not exists read_via text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fix_hold_decisions_read_via_check') then
    alter table public.fix_hold_decisions
      add constraint fix_hold_decisions_read_via_check
      check (read_via is null or read_via in ('console', 'github_review', 'not_required', 'none'));
  end if;
end $$;

-- P1-6: the owner's targets for N6's verified-person numbers, set in the console (Promises). Null
-- means the owner has not set one yet, and the console says so; nothing here picks a number.
--   verified_decision_target_high   share of high-risk "fine" decisions made after opening the diff
--   verified_decision_target_other  share of fix decisions made by a verified person
alter table public.project_settings add column if not exists verified_decision_target_high numeric;
alter table public.project_settings add column if not exists verified_decision_target_other numeric;
alter table public.project_settings add column if not exists verified_decision_targets_set_by uuid;
alter table public.project_settings add column if not exists verified_decision_targets_set_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_settings_verified_target_high_range') then
    alter table public.project_settings
      add constraint project_settings_verified_target_high_range
      check (verified_decision_target_high is null or (verified_decision_target_high >= 0 and verified_decision_target_high <= 1));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_verified_target_other_range') then
    alter table public.project_settings
      add constraint project_settings_verified_target_other_range
      check (verified_decision_target_other is null or (verified_decision_target_other >= 0 and verified_decision_target_other <= 1));
  end if;
end $$;
