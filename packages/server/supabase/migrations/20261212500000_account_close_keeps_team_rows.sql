-- =============================================================================
-- Migration: 20261212500000_account_close_keeps_team_rows
-- Purpose:   When a person closes their account (api/routes/account-close.ts), what belongs to
--            a team that stays, stays, with the link to the person set to null. Only the
--            person's own things go (lead, 2026-12-07).
--
-- These four columns cascaded from auth.users, so a member's account close deleted team
-- rows with it:
--   invitations.invited_by                     invitations they sent (pending ones are handed
--                                              to the team owner by the close itself)
--   report_bulk_mutations.admin_id             bulk edits on the team's reports
--   plugin_submissions.submitted_by            plugins they sent to the marketplace
--   intelligence_generation_jobs.requested_by  intelligence reports they asked for (the close
--                                              deletes their queued ones itself)
-- Each becomes nullable with ON DELETE SET NULL. Readers already treat a missing person as
-- unknown (the console shows "an admin" for an invitation with no inviter).
--
-- Locks: DROP CONSTRAINT takes an ACCESS EXCLUSIVE lock on the table (and on auth.users for the
-- trigger), held until the migration commits. The new key is added NOT VALID and then validated,
-- which scans each table once. Rows on production 2026-12-07: invitations 5,
-- report_bulk_mutations 9, plugin_submissions 0, intelligence_generation_jobs 4, so the locks last
-- milliseconds. lock_timeout 5s: a busy table fails the migration instead of queueing others
-- behind it; run it again.
-- Idempotent: drops each constraint by name if it exists and adds it back.
-- Verify:
--   select conrelid::regclass, pg_get_constraintdef(oid) from pg_constraint
--    where conname in ('invitations_invited_by_fkey', 'report_bulk_mutations_admin_id_fkey',
--                      'plugin_submissions_submitted_by_fkey', 'intelligence_generation_jobs_requested_by_fkey');
--   -- each: ... REFERENCES auth.users(id) ON DELETE SET NULL
-- Rollback (only when no row has a null in these columns):
--   alter table ... alter column ... set not null; and the constraint back with ON DELETE CASCADE.
-- =============================================================================

SET lock_timeout = '5s';

ALTER TABLE public.invitations ALTER COLUMN invited_by DROP NOT NULL;
ALTER TABLE public.invitations DROP CONSTRAINT IF EXISTS invitations_invited_by_fkey;
ALTER TABLE public.invitations
  ADD CONSTRAINT invitations_invited_by_fkey
  FOREIGN KEY (invited_by) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.invitations VALIDATE CONSTRAINT invitations_invited_by_fkey;

ALTER TABLE public.report_bulk_mutations ALTER COLUMN admin_id DROP NOT NULL;
ALTER TABLE public.report_bulk_mutations DROP CONSTRAINT IF EXISTS report_bulk_mutations_admin_id_fkey;
ALTER TABLE public.report_bulk_mutations
  ADD CONSTRAINT report_bulk_mutations_admin_id_fkey
  FOREIGN KEY (admin_id) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.report_bulk_mutations VALIDATE CONSTRAINT report_bulk_mutations_admin_id_fkey;

ALTER TABLE public.plugin_submissions ALTER COLUMN submitted_by DROP NOT NULL;
ALTER TABLE public.plugin_submissions DROP CONSTRAINT IF EXISTS plugin_submissions_submitted_by_fkey;
ALTER TABLE public.plugin_submissions
  ADD CONSTRAINT plugin_submissions_submitted_by_fkey
  FOREIGN KEY (submitted_by) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.plugin_submissions VALIDATE CONSTRAINT plugin_submissions_submitted_by_fkey;

ALTER TABLE public.intelligence_generation_jobs ALTER COLUMN requested_by DROP NOT NULL;
ALTER TABLE public.intelligence_generation_jobs DROP CONSTRAINT IF EXISTS intelligence_generation_jobs_requested_by_fkey;
ALTER TABLE public.intelligence_generation_jobs
  ADD CONSTRAINT intelligence_generation_jobs_requested_by_fkey
  FOREIGN KEY (requested_by) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.intelligence_generation_jobs VALIDATE CONSTRAINT intelligence_generation_jobs_requested_by_fkey;
