-- =============================================================================
-- Migration: 20261211100000_reports_closed_reason_moved_to_other_app
-- Purpose:   A Security drift report can close as "moved", not as fixed.
--
-- On a Supabase project several apps share, a drift report ("made outside your
-- migrations") could list objects another connected app made, or that no connected
-- app made. With the release flag drift_attribution_v2 each object shows on one app
-- only (security-check/drift-owner.ts), so a report can lose its objects while they
-- still exist. Closing it as verified would count a move as a fix. `moved_to_other_app`
-- is a silent reason only the Security scan sets (_shared/report-close-reasons.ts);
-- the PATCH route refuses it.
--
-- Same shape as 20261209190000: read the live CHECK's values, add the new one, and
-- rebuild it only when it is missing (idempotent; refuses to guess if the CHECK is gone).
-- Rollback (only when no row uses it):
--   update public.reports set closed_reason = 'working_as_intended' where closed_reason = 'moved_to_other_app';
--   then rebuild reports_closed_reason_check without 'moved_to_other_app' the same way.
-- =============================================================================

DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['moved_to_other_app'];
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
