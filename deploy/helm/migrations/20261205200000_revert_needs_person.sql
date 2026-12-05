-- =============================================================================
-- fix_regressions.revert_state gains 'needs_person' and 'kept'
--
-- REGRESSION (2026-12-05): Mushi opened a revert PR of a security floor bump
-- because checks failed on its merge commit, though those checks had already
-- failed before the merge or passed on a later commit that still had the fix.
-- The fix-verifier now reads each failing check on earlier and later commits
-- before it counts the failure against the fix, and never reverts a security
-- fix on its own. When it cannot or must not revert, the row says a person
-- decides: 'needs_person', with the reason in `detail` and the evidence in
-- `evidence.attribution` / `evidence.revert`. 'kept': a person read it and
-- kept the fix (Pipeline > What's stuck > Keep the fix); Undo sets needs_person.
--
-- Additive: one more allowed value; every existing row stays valid.
-- =============================================================================

ALTER TABLE public.fix_regressions DROP CONSTRAINT IF EXISTS fix_regressions_revert_state_check;
ALTER TABLE public.fix_regressions
  ADD CONSTRAINT fix_regressions_revert_state_check
  CHECK (revert_state = ANY (ARRAY['none'::text, 'pr_opened'::text, 'pr_merged'::text, 'pr_closed'::text, 'not_safe'::text, 'off'::text, 'failed'::text, 'needs_person'::text, 'kept'::text]));
