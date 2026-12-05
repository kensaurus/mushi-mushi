-- ============================================================================
-- A claim records what actually ran, and what the lane asked for (2026-12-05).
--
-- work_claims.model / agent are the lane's at claim time (20261204500000). A
-- worker that cannot run the lane's agent (not installed, signed out, out of
-- usage) runs the machine's own agent instead, often on that agent's default
-- model. The claim kept naming the lane's model, so the model record (ADR 0102)
-- credited a model that never ran. The worker now sends `ranAs` with its
-- outcome (CLI 0.46+); when it differs, model / agent become what ran and the
-- lane's ask moves here, so the console can say "ran on X (lane asked for Y)".
--
-- Additive; safe in either deploy order (the done route writes without these
-- columns while they are missing).
-- ============================================================================

ALTER TABLE public.work_claims
  ADD COLUMN IF NOT EXISTS asked_model text CHECK (asked_model IS NULL OR char_length(asked_model) <= 120),
  ADD COLUMN IF NOT EXISTS asked_agent text CHECK (asked_agent IS NULL OR char_length(asked_agent) <= 40);

COMMENT ON COLUMN public.work_claims.asked_model IS
  'ADR 0121: the model the lane asked for, set only when the worker ran another (model then holds what ran). NULL: it ran what was asked.';
COMMENT ON COLUMN public.work_claims.asked_agent IS
  'ADR 0121: the coding agent the lane asked for, set only when the worker ran another (agent then holds what ran).';
