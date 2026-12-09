-- =============================================================================
-- Migration: 20261215130000_report_close_reasons
-- Purpose:   A security finding can close as "Accept the risk" (closed_reason 'accepted_risk').
--
-- Owner's live walk 2026-12-09 (F14): a dependency advisory with no patched version had nothing
-- to upgrade to, and the bug page's only ways to close it were "It is fixed" and "Not a code bug".
-- An owner now accepts its risk with a required reason and a day to look at it again (kept in
-- custom_metadata.accepted_risk). The PATCH route allows it only on a security finding
-- (security_advisory, security_scan, security_check) and tells nobody
-- (_shared/report-close-reasons.ts). "Happened once, not reproducible" reuses 'not_reproducible',
-- which the CHECK already allows.
--
-- Same shape as 20261211100000: read the live CHECK's values, add the new one, and rebuild it
-- only when it is missing (idempotent; refuses to guess if the CHECK is gone).
-- Rollback (only when no row uses it):
--   update public.reports set closed_reason = 'wont_fix' where closed_reason = 'accepted_risk';
--   then rebuild reports_closed_reason_check without 'accepted_risk' the same way.
-- =============================================================================

DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['accepted_risk'];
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
