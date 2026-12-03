-- ============================================================================
-- 20261202200000_merge_scopes_and_approvals (ADR 0088)
--
-- ADDITIVE: apply BEFORE deploying api and mcp. Until it is applied, a key
-- asking to merge or dispatch gets 503 APPROVALS_UNAVAILABLE (the approvals
-- table is missing) instead of acting, and keys cannot carry the new scopes.
--
-- 1. project_api_keys.scopes gains two scopes. Neither is implied by
--    mcp:write; api_key_has_scope already grants every scope other than
--    mcp:read only when the key carries it verbatim, so it is unchanged.
--      fixes:merge     ask Mushi to merge a fix's pull request
--      fixes:dispatch  ask Mushi to start a fix agent on a report
--    Every value the CHECK allowed before (20261117120000) is kept.
-- 2. Existing keys: no key gets fixes:merge. Active keys that carry mcp:write
--    get fixes:dispatch, because they could start fix agents before and every
--    key-made dispatch now waits for a person's OK (2.) anyway, so `mushi fix`
--    and MCP dispatch_fix keep working. Inactive keys are left alone.
-- 3. approvals: one row per action a key asked for that needs a person's OK
--    (a merge or a fix dispatch). The action runs when a project member
--    approves it in the console (or Slack, later). Service role only.
--
-- Verify:
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'project_api_keys_scopes_valid'; -- lists fixes:merge, fixes:dispatch
--   select count(*) from project_api_keys where 'fixes:merge' = any(scopes); -- 0
--   select count(*) from project_api_keys where is_active and 'mcp:write' = any(scopes) and not ('fixes:dispatch' = any(scopes)); -- 0
--   select relrowsecurity from pg_class where relname = 'approvals'; -- t
--   select has_table_privilege('authenticated', 'public.approvals', 'select'); -- f
-- ============================================================================

-- ── project_api_keys.scopes ────────────────────────────────────────────────
ALTER TABLE public.project_api_keys
  DROP CONSTRAINT IF EXISTS project_api_keys_scopes_valid;

ALTER TABLE public.project_api_keys
  ADD CONSTRAINT project_api_keys_scopes_valid
  CHECK (
    scopes <@ array['report:write', 'mcp:read', 'mcp:write', 'activity:write', 'rewards:read', 'voice:write', 'runner:write', 'worker:run', 'ops:write', 'fixes:merge', 'fixes:dispatch']::text[]
    AND cardinality(scopes) > 0
  );

COMMENT ON FUNCTION public.api_key_has_scope(text[], text) IS
  'True iff p_scopes grants p_required. mcp:write implies mcp:read. Other scopes (activity:write, rewards:read, voice:write, runner:write, worker:run, ops:write, fixes:merge, fixes:dispatch) must be present verbatim.';

UPDATE public.project_api_keys
   SET scopes = array_append(scopes, 'fixes:dispatch'),
       updated_at = now()
 WHERE is_active
   AND 'mcp:write' = ANY(scopes)
   AND NOT ('fixes:dispatch' = ANY(scopes));

-- ── approvals ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.approvals (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id            uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  kind                  text NOT NULL CHECK (kind IN ('fix_merge', 'fix_dispatch')),
  -- What the action is about: fix_merge { fixAttemptId, prNumber, repo, headSha },
  -- fix_dispatch { reportId, agent?, targetRepoId?, cursorModel?, inventoryActionNodeId? }.
  target                jsonb NOT NULL CHECK (jsonb_typeof(target) = 'object'),
  -- One pending approval per action: kind + the thing it acts on (+ head for a merge).
  target_key            text NOT NULL CHECK (char_length(target_key) BETWEEN 1 AND 300),
  -- One plain line the console and Slack show ("Merge PR #195 in acme/app").
  summary               text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 300),
  requested_by_key_id   uuid REFERENCES public.project_api_keys(id) ON DELETE SET NULL,
  requested_by_user_id  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- The key's prefix (mushi_xxxxxx) so a person can tell which key asked.
  requested_by_key_prefix text CHECK (requested_by_key_prefix IS NULL OR char_length(requested_by_key_prefix) <= 20),
  -- What the caller says it is (mcp, cli, api): shown, never trusted.
  requested_via         text CHECK (requested_via IS NULL OR char_length(requested_via) <= 40),
  status                text NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'approved', 'declined', 'expired', 'failed')),
  approver_user_id      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_via           text CHECK (decided_via IS NULL OR decided_via IN ('console', 'slack')),
  reason                text CHECK (reason IS NULL OR char_length(reason) <= 500),
  -- What happened when the action ran ({ merged, sha } or { dispatchId }, or { code, message } when it failed).
  result                jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz NOT NULL,
  decided_at            timestamptz,
  CONSTRAINT approvals_decided_has_time CHECK ((status = 'pending') = (decided_at IS NULL) OR status = 'expired'),
  CONSTRAINT approvals_expiry_after_create CHECK (expires_at > created_at)
);

COMMENT ON TABLE public.approvals IS
  'Actions an API key asked for that wait for a person (ADR 0088): fix_merge, fix_dispatch. The action runs when a project member approves (console or Slack); it is pinned to what was asked (a merge to the head commit) and every merge gate runs again. Service role only.';

CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_pending
  ON public.approvals (project_id, target_key)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS approvals_project_status_created
  ON public.approvals (project_id, status, created_at DESC);

ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.approvals FROM anon, authenticated;
GRANT ALL ON public.approvals TO service_role;
