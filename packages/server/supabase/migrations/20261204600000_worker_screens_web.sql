-- ============================================================================
-- 20261204600000_worker_screens_web
--
-- Screens "Check signed-in pages" (ADR 0110). "Check my website" opens the
-- pages signed out; an app whose pages are behind a sign-in could only be
-- re-checked with a capture script by hand. Now a computer of the person's
-- (a local worker, ADR 0048) opens the app's address in its own browser,
-- signs in with a test account when the app has them on (ADR 0073), takes
-- the pages and uploads them into the queued run, as a phone capture does
-- (ADR 0079). The test account goes to that computer in the claim answer
-- only; nothing stores its password, and the website check never gets one.
--
--   work_hosts.takes   gains 'screens_web': only a daemon that says its
--                      mushi-ux can take signed-in pages is offered one (an
--                      older daemon would read the claim as a phone app's).
--   ux_runs            no new column: a web capture is a queued scorecard row
--                      with current_progress { kind: 'worker_capture',
--                      platform: 'web', url, viewport, pages }, under the same
--                      one-open-capture-per-app index.
--
-- ADDITIVE: the CHECK only widens. Apply BEFORE deploying api, api-ext and
-- api-loop: a daemon that sends takes 'screens_web' to a database whose CHECK
-- does not list it cannot register its host.
--
-- Verify after apply:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check'; -- has screens_web
-- ============================================================================

ALTER TABLE public.work_hosts DROP CONSTRAINT IF EXISTS work_hosts_takes_check;
ALTER TABLE public.work_hosts
  ADD CONSTRAINT work_hosts_takes_check CHECK (takes <@ ARRAY['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web']::text[]);

COMMENT ON COLUMN public.work_hosts.takes IS
  'Claim kinds beyond its lanes'' modes the daemon says it can run, from a closed list: fresh_eyes, fresh_eyes_persona (ADR 0053, 0073), screens_capture (ADR 0079: it found adb and an Android emulator), screens_web (ADR 0110: its mushi-ux takes a website''s signed-in pages). A daemon that predates the list sends none and is never offered such a claim.';
