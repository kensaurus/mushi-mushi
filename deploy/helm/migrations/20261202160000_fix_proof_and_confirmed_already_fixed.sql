-- =============================================================================
-- Migration: 20261202160000_fix_proof_and_confirmed_already_fixed
-- =============================================================================
-- APPLY ORDER: before the edge functions of the same change (merge-queue,
-- api, api-ext, fix-verifier, fix-worker, site-watch-poll). Additive only:
-- new columns with safe defaults. No row is rewritten. Every reader of a new
-- column retries without it (42703 / PGRST204), so code that deploys first
-- keeps working and treats each setting as off.
--
-- ADR 0083 (proof for every agent kind):
--   project_settings.merge_without_ci  The merge queue and release trains
--     used to merge a PR that no CI tested (a repo with no checks at all) on
--     the AI review alone. Now they hold it, unless the app's owner or admin
--     turns this on. Off by default.
--
-- ADR 0082 (an "already fixed" verdict needs proof):
--   sentry_verdict_notes.verdict accepts 'already_fixed'. A verdict nothing
--   confirmed no longer resolves the Sentry issue; it leaves one comment
--   ("says fixed, waiting to confirm"), claimed once per issue like the other
--   verdicts. Until this is applied that claim fails and no comment is made;
--   nothing else changes.
-- =============================================================================

alter table public.project_settings
  add column if not exists merge_without_ci boolean not null default false;

comment on column public.project_settings.merge_without_ci is
  'ADR 0083: the merge queue and release trains may merge a PR that no CI check tested. Off by default; owners and admins set it on the Fixes page.';

alter table public.sentry_verdict_notes
  drop constraint if exists sentry_verdict_notes_verdict_check;

alter table public.sentry_verdict_notes
  add constraint sentry_verdict_notes_verdict_check
  check (verdict in ('needs_human', 'not_actionable', 'wrong_repo', 'assign', 'already_fixed'));
