-- =============================================================================
-- Migration: 20261209190000_reports_closed_reason_sample_data
-- Purpose:   A sample report closes as "Sample data" (user-walk 2026-12-06).
--
-- The sample bug every new project starts with, a "Send a test report" report and
-- the marketing demo seed all say "dismiss it when you're done", but no close reason
-- fitted: people picked "Test or false alarm" or "No reason". `sample_data` is a
-- silent reason (nobody is told) that the PATCH route allows only on a report whose
-- custom_metadata.source marks it as a sample (_shared/report-close-reasons.ts).
--
-- Same shape as 20261201180000: read the live CHECK's values, add the new one, and
-- rebuild it only when it is missing (idempotent; refuses to guess if the CHECK is gone).
-- Rollback (only when no row uses it):
--   update public.reports set closed_reason = 'false_alarm' where closed_reason = 'sample_data';
--   then rebuild reports_closed_reason_check without 'sample_data' the same way.
-- =============================================================================

DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['sample_data'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.reports'::regclass
     AND conname = 'reports_closed_reason_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'reports_closed_reason_check not found; refusing to guess the allowed reasons';
  END IF;

  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_vals
    FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_vals IS NULL OR array_length(v_vals, 1) = 0 THEN
    RAISE EXCEPTION 'could not read the values of reports_closed_reason_check: %', v_def;
  END IF;
  IF v_add <@ v_vals THEN
    RETURN;
  END IF;

  EXECUTE 'ALTER TABLE public.reports DROP CONSTRAINT reports_closed_reason_check';
  EXECUTE format(
    'ALTER TABLE public.reports ADD CONSTRAINT reports_closed_reason_check CHECK (closed_reason IS NULL OR closed_reason IN (%s))',
    (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM (SELECT DISTINCT unnest(v_vals || v_add) AS x) u)
  );
END $$;
