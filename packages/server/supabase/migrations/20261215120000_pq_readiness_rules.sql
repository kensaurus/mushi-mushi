-- ADR 0136: post-quantum readiness by layer (Security › Encryption, release flag pq_readiness).
--
-- Its runs are stored like the radar's (one gate_runs row, its gate_findings) on their own gate,
-- portfolio_radar_pq, so they never mix into portfolio_radar's status or read model.
-- gate_findings needs nothing: rule_id is free text and severity is already info/warn/error.
-- gate_runs.gate has an allowlist CHECK, so this appends the one new value, reading the current
-- values the way 20261022112045 does (never restating the list). Additive and idempotent.

DO $$
DECLARE
  v_def  text;
  v_vals text[];
  v_add  text[] := ARRAY['portfolio_radar_pq'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
    FROM pg_constraint
   WHERE conrelid = 'public.gate_runs'::regclass
     AND conname = 'gate_runs_gate_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'gate_runs_gate_check not found; refusing to guess the allowed gates';
  END IF;
  SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_vals
    FROM regexp_matches(v_def, '''([^'']+)''', 'g') AS m;
  IF v_vals IS NULL OR array_length(v_vals, 1) = 0 THEN
    RAISE EXCEPTION 'could not read the values of gate_runs_gate_check: %', v_def;
  END IF;
  IF v_add <@ v_vals THEN
    RETURN;
  END IF;
  EXECUTE 'ALTER TABLE public.gate_runs DROP CONSTRAINT gate_runs_gate_check';
  EXECUTE format(
    'ALTER TABLE public.gate_runs ADD CONSTRAINT gate_runs_gate_check CHECK (gate IN (%s))',
    (SELECT string_agg(quote_literal(x), ', ' ORDER BY x) FROM (SELECT DISTINCT unnest(v_vals || v_add) AS x) u)
  );
END $$;

COMMENT ON CONSTRAINT gate_runs_gate_check ON public.gate_runs IS
  'Allowlist of valid gate discriminators. portfolio_radar / portfolio_radar_ci / portfolio_radar_vulns / store_review '
  'are the app hole checks (ADR 0017, ADR 0038); portfolio_radar_pq is post-quantum readiness by layer (ADR 0136); '
  'radar is Mushi''s own setup checks (T1). '
  'Extend it by reading the current values (see 20261002140100), not by restating a list. '
  'Last extended: 2026-12-15.';
