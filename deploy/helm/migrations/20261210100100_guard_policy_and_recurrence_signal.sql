-- =============================================================================
-- Migration: 20261210100100_guard_policy_and_recurrence_signal
-- Purpose:   ADR 0129 (bug guards).
--   1. project_settings.guard_policy: off | warn | require, default warn. The
--      quality gate's `guard` check (flag fix_guard_gate) is shown in warn and
--      holds a fix only in require (ADR 0083 amended: proof stays optional by
--      default).
--   2. fix_regressions.signal gains 'recurred_after_watch': a deterministic
--      recurrence (Sentry, CloudWatch, a matching error fingerprint) of a
--      report whose fix shipped, after the 72 h watch (flag guard_recurrence_link).
--
-- Additive: one column with a default, and a CHECK that allows one more value.
-- Every existing row and value stays valid.
--
-- Verify:
--   select guard_policy, count(*) from public.project_settings group by 1;   -- all 'warn'
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'fix_regressions_signal_check';
--
-- Rollback:
--   delete from public.fix_regressions where signal = 'recurred_after_watch';
--   alter table public.fix_regressions drop constraint if exists fix_regressions_signal_check;
--   alter table public.fix_regressions add constraint fix_regressions_signal_check
--     check (signal in ('ci_failed_on_merge', 'report_reopened', 'new_report_in_changed_file', 'person_asked'));
--   alter table public.project_settings drop column if exists guard_policy;
-- =============================================================================

set lock_timeout = '5s';

alter table public.project_settings
  add column if not exists guard_policy text not null default 'warn'
    check (guard_policy in ('off', 'warn', 'require'));

comment on column public.project_settings.guard_policy is
  'ADR 0129: the quality gate''s guard check. off: not run; warn (default): shown, never holds; require: a fix without a proven guard waits for an owner''s approval.';

alter table public.fix_regressions drop constraint if exists fix_regressions_signal_check;
alter table public.fix_regressions
  add constraint fix_regressions_signal_check
  check (signal in ('ci_failed_on_merge', 'report_reopened', 'new_report_in_changed_file', 'person_asked', 'recurred_after_watch'));
