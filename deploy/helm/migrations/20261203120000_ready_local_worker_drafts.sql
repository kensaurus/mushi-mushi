-- ============================================================================
-- 20261203120000_ready_local_worker_drafts
--
-- ADDITIVE. Safe to apply before or after the functions: agent-pr-review
-- treats a missing column as before (it marks the draft ready).
--
--   project_settings.ready_local_worker_drafts  A "merge" AI review marked
--     every agent's draft PR ready, so its CI ran. Once ready, "Decide for me"
--     and the release trains merge it. For a draft a local worker (or another
--     agent Mushi did not dispatch) opened, no person had chosen to ship it.
--     Now the review marks such a draft ready only when the app's owner or
--     admin turns this on (Fixes page, merge queue). Mushi's own PRs
--     (fix-worker, the cloud agents it dispatched) are readied as before.
--
-- Apps that already let Mushi decide keep what they had; new apps start off.
-- ============================================================================

alter table public.project_settings
  add column if not exists ready_local_worker_drafts boolean not null default false;

comment on column public.project_settings.ready_local_worker_drafts is
  'A merge AI review marks a local worker''s draft PR ready (so CI runs and trains can merge it). Off by default; owners and admins set it on the Fixes page.';

update public.project_settings
   set ready_local_worker_drafts = true
 where auto_decide_enabled = true
   and ready_local_worker_drafts = false;
