-- =============================================================================
-- Migration: 20261208160000_fix_decisions_console_unverified
-- Purpose:   Release 9 (lead, 2026-12-06). A console decision whose automation
--            signals conflict (a headless or driver user agent while the
--            browser says navigator.webdriver is false) is recorded with
--            actor_evidence 'console_unverified' and decided_by_kind
--            'external'. fix_outcome_baseline counts a person's decision only
--            with console_session or a human review, so an unverified one never
--            enters the Beta trust maths. Schema only: widens one CHECK.
--
-- Rollback (only while no row uses the new value):
--   alter table public.fix_decisions drop constraint if exists fix_decisions_actor_evidence_check;
--   alter table public.fix_decisions add constraint fix_decisions_actor_evidence_check
--     check (actor_evidence in ('console_session', 'console_automation', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none'));
-- =============================================================================

do $$
begin
  if to_regclass('public.fix_decisions') is null then
    return;
  end if;
  alter table public.fix_decisions drop constraint if exists fix_decisions_actor_evidence_check;
  alter table public.fix_decisions add constraint fix_decisions_actor_evidence_check
    check (actor_evidence in ('console_session', 'console_automation', 'console_unverified', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none'));
  comment on column public.fix_decisions.actor_evidence is
    'console_session (a console user, not automated), console_automation (the console under a driven browser), console_unverified (automation signals conflict: never counted as a person), github_login (a human GitHub account: may be an agent using that account''s token), github_bot, mushi_app, fold_listing (closed into or shipped in a batch PR), none (seen by a sweep that could not tell).';
end $$;
