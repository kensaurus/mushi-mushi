-- =============================================================================
-- Migration: 20261212600400_tester_region_rule_from
-- Purpose:   Record when the Bounties country rule (legal review L10) took effect: the moment this
--            migration runs at deploy. Existing testers who live in the EU or EEA keep full access
--            for 30 days from then (Terms section 16 notice), read by _shared/tester-region.ts.
--            A hand-set date in code would one day differ from the real release day.
--
-- Idempotent: a later run keeps the first date.
-- Verify:   select value from public.mushi_runtime_config where key = 'tester_region_rule_from';
-- Rollback: delete from public.mushi_runtime_config where key = 'tester_region_rule_from';
--           (with no row, nobody gets the grace and the rule applies to everyone.)
-- =============================================================================

INSERT INTO public.mushi_runtime_config (key, value, updated_at)
VALUES ('tester_region_rule_from', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), now())
ON CONFLICT (key) DO NOTHING;
