-- ============================================================================
-- The coding agent per local lane (ADR 0080, 2026-12-01).
--
-- The owner wants one worker to spend a Cursor account's leftover credits on
-- some apps while the rest keep running Claude Code. A machine had one agent
-- for all its lanes (`mushi work --daemon --agent`, worker.json `agent`).
--
-- agent: 'claude' or 'cursor'; NULL = the machine's own default. The
-- heartbeat sends it beside each lane's settings, never inside them (an older
-- daemon refuses an unknown setting and would drop the lane), and the claim
-- carries it. A machine that cannot run the lane's agent (not installed,
-- signed out) runs its default instead and says so. Additive: every existing
-- lane reads NULL and keeps running as it does now.
-- ============================================================================

ALTER TABLE public.work_lanes
  ADD COLUMN IF NOT EXISTS agent text
    CHECK (agent IS NULL OR agent IN ('claude', 'cursor'));

COMMENT ON COLUMN public.work_lanes.agent IS
  'Coding agent this lane runs (claude, cursor); NULL = the machine default. Sent beside the lane settings and on claims (ADR 0080).';
