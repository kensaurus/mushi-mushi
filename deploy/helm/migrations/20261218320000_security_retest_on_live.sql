-- A security fix's re-test once it is seen live (2026-12-17).
--
-- security_check_runs.trigger gains 'fix_live': fix-verifier asks the security-check function to
-- re-test one report when its fix is first seen live. That run judges and updates only that report
-- (still open, or closed as proven) and never files one; the readers of "the latest scan" skip it.
--
-- Widens a CHECK only. Apply before deploying security-check and fix-verifier. Changes no row.
alter table public.security_check_runs drop constraint if exists security_check_runs_trigger_check;
alter table public.security_check_runs
  add constraint security_check_runs_trigger_check
  check (trigger in ('manual', 'mcp', 'cron', 'fix_merged', 'verify_fix', 'fix_live'));
