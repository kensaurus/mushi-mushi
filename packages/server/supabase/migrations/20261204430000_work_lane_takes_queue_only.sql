-- ============================================================================
-- "Queue only" as a fix lane's Takes setting (2026-12-04).
--
-- A lane set to "Critical only" still took a fresh critical report (a test
-- report filed as critical), when its owner wanted it to work only on the
-- reports they queued for it. work_lanes.min_severity now also takes
-- 'queue_only': the claim route reads no ranked report for that lane, only its
-- queue. Like the severity floors it is server-only: the heartbeat never sends
-- it, so a daemon of any version claims through the server and obeys it.
--
-- Deploy order: this migration first. New code before it answers a PATCH to
-- 'queue_only' with NOT_READY (the old check refuses it with 23514). Old code
-- after a lane was set to 'queue_only' reads it as no floor (every report).
-- ============================================================================

ALTER TABLE public.work_lanes DROP CONSTRAINT IF EXISTS work_lanes_min_severity_check;
ALTER TABLE public.work_lanes
  ADD CONSTRAINT work_lanes_min_severity_check
    CHECK (min_severity IS NULL OR min_severity IN ('critical', 'high', 'medium', 'queue_only'));

COMMENT ON COLUMN public.work_lanes.min_severity IS
  'Takes: lowest severity the lane claims from the ranked list (critical, high, medium), or queue_only (its queue only, no ranked report); NULL = all. Queued reports ignore the floor.';
