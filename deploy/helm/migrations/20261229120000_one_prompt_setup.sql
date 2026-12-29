-- ============================================================================
-- 20261229120000_one_prompt_setup (ADR 0170)
--
-- ADDITIVE: apply BEFORE deploying api and mcp. Until it is applied, a setup
-- plan is refused with 503 APPROVALS_UNAVAILABLE and nothing else changes.
--
-- approvals.kind also takes 'settings_setup': an AI agent's plan for an app's
-- settings, waiting for a person's one press. target holds what the person sees,
-- { wish, rows: [{ set, what, was, to, why }], already, notes }, and never
-- changes; result holds what each row became, and undoneAt after an undo.
--
-- Verify:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'approvals_kind_check'; -- lists settings_setup
-- ============================================================================

ALTER TABLE public.approvals
  DROP CONSTRAINT IF EXISTS approvals_kind_check;

ALTER TABLE public.approvals
  ADD CONSTRAINT approvals_kind_check
  CHECK (kind IN ('fix_merge', 'fix_dispatch', 'settings_setup'));

COMMENT ON TABLE public.approvals IS
  'Actions an API key asked for that wait for a person (ADR 0088, 0170): fix_merge, fix_dispatch, settings_setup. The action runs once, when a project member approves; a merge is pinned to the head commit asked about and passes every merge gate again, a setup writes only the rows shown and can be undone once. Service role only.';
