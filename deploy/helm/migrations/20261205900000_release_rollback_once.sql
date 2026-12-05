-- =============================================================================
-- release_rollbacks: one standing rollback per release
--
-- "Roll back this release" opens a revert PR and can start the app's deploy
-- workflow. A second request for the same release (a double click, a retry,
-- two people) opened another revert attempt and started the deploy again.
-- The route now claims the release first: it inserts the row as 'running'
-- before anything runs, and a second insert for the same release fails on
-- this index, so the second request answers with the first one's row.
--
-- 'failed' rows and lifted rows do not count: after a failed attempt, or once
-- an owner/admin lifted the freeze, the release may be rolled back again.
--
-- Additive: one more allowed state; existing rows stay valid (0 rows live on
-- 2026-12-05).
-- =============================================================================

ALTER TABLE public.release_rollbacks DROP CONSTRAINT IF EXISTS release_rollbacks_state_check;
ALTER TABLE public.release_rollbacks
  ADD CONSTRAINT release_rollbacks_state_check
  CHECK (state IN ('running', 'done', 'partial', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS release_rollbacks_train_once
  ON public.release_rollbacks (train_id)
  WHERE train_id IS NOT NULL AND state <> 'failed' AND lifted_at IS NULL;

COMMENT ON INDEX public.release_rollbacks_train_once IS
  'One standing rollback per release train: the claim the rollback route inserts first (state running) makes a second request return the first instead of redeploying again.';
