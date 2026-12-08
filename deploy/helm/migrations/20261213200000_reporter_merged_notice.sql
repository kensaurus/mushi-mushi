-- =============================================================================
-- Migration: 20261213200000_reporter_merged_notice
-- =============================================================================
-- APPLY ORDER: before the edge functions of the same change (api, fix-verifier
-- and every function that bundles _shared/fix-merge.ts). Once they deploy, a
-- fix merge writes a reporter_notifications row of type 'merged'; without this
-- migration that insert fails the type CHECK and the reporter hears nothing.
-- Additive only: the CHECK gains one value, one partial index is added. No row
-- is rewritten.
--
-- ADR 0131 N4 (displays agree with reality). Until now a merged fix told its
-- reporter "The bug you reported has been fixed! Tap to confirm it works for
-- you." the moment the PR merged, while the fix could be days from the app.
-- Now (_shared/reporter-fix-notice.ts):
--   merged  at merge or ship: "We merged a fix for your report. We'll tell
--           you once it's in the app." In-app only.
--   fixed   when fix-verifier proves the fix live (fix_attempts.live_at,
--           migration 20261202110000), or 7 days after ship with no deploy
--           signal, worded for that. Dedupe key 'shipped', so one per reporter.
--
-- 1. reporter_notifications_type_check: every value of 20261002120100 plus
--    'merged'. NOTIFICATION_TYPES in _shared/notifications.ts is pinned to this
--    list by reporter-loop-notifications.test.ts.
-- 2. fix_attempts_live_at_idx: fix-verifier reads the attempts proven live in
--    the last 24 h on every tick.
--
-- Check after apply:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'reporter_notifications_type_check';   -- lists 'merged'
--   select indexdef from pg_indexes where indexname = 'fix_attempts_live_at_idx';
-- =============================================================================

alter table public.reporter_notifications
  drop constraint if exists reporter_notifications_type_check;

alter table public.reporter_notifications
  add constraint reporter_notifications_type_check
  check (notification_type in (
    'classified', 'reviewing', 'confirmed', 'fix_started', 'merged', 'fixed', 'released',
    'verified', 'reopened', 'dismissed', 'closed', 'duplicate_linked',
    'info_requested', 'comment_reply', 'points_awarded', 'admin_message_seen',
    'fix_failed', 'reward'
  ));

create index if not exists fix_attempts_live_at_idx
  on public.fix_attempts (live_at)
  where live_at is not null;

notify pgrst, 'reload schema';
