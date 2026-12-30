-- Audit trail contract (ADR 0090, migration 20261202220000).
-- Run after migrations, as a superuser (the tamper cases bypass triggers the
-- way only a database superuser can):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/audit_trail.test.sql
-- Concurrency: tests/audit_trail_concurrency.sh.
--
-- 1. No role, service_role included, can change or remove an audit row.
-- 2. Deleting a project keeps its audit rows and MCP call rows.
-- 3. The per-project hash chain verifies, and any edit, gap or missing tail is
--    reported at the right row.
-- 4. Owners and admins read their project's log; members and strangers don't.
-- 5. Only the two prune functions delete, and they leave a checkpoint and an
--    audit row.
-- 6. Every local agent run writes a start and an end row; a run whose start
--    row cannot be written does not start.

BEGIN;

-- ─── Fixtures ──────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, email) VALUES
  ('a0d17000-0000-4000-8000-000000000001', 'owner@example.test'),
  ('a0d17000-0000-4000-8000-000000000002', 'admin@example.test'),
  ('a0d17000-0000-4000-8000-000000000003', 'member@example.test'),
  ('a0d17000-0000-4000-8000-000000000004', 'stranger@example.test'),
  ('a0d17000-0000-4000-8000-000000000005', 'keyowner@example.test');
INSERT INTO public.organizations (id, slug, name, owner_id, plan_id)
VALUES ('a0d17000-0000-4000-8000-0000000000f1', 'audit-trail-test', 'Audit Trail Test Org',
        'a0d17000-0000-4000-8000-000000000001', 'free_cloud');
INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
  ('a0d17000-0000-4000-8000-0000000000f1', 'a0d17000-0000-4000-8000-000000000001', 'owner'),
  ('a0d17000-0000-4000-8000-0000000000f1', 'a0d17000-0000-4000-8000-000000000002', 'admin'),
  ('a0d17000-0000-4000-8000-0000000000f1', 'a0d17000-0000-4000-8000-000000000003', 'member');
INSERT INTO public.projects (id, name, slug, owner_id, organization_id) VALUES
  ('a0d17000-0000-4000-8000-0000000000e1', 'Kept', 'audit-kept', 'a0d17000-0000-4000-8000-000000000001', 'a0d17000-0000-4000-8000-0000000000f1'),
  ('a0d17000-0000-4000-8000-0000000000e2', 'Pruned', 'audit-pruned', 'a0d17000-0000-4000-8000-000000000001', 'a0d17000-0000-4000-8000-0000000000f1'),
  ('a0d17000-0000-4000-8000-0000000000e3', 'Doomed', 'audit-doomed', 'a0d17000-0000-4000-8000-000000000001', 'a0d17000-0000-4000-8000-0000000000f1');
INSERT INTO public.project_api_keys (id, project_id, owner_user_id, is_org_scoped, key_prefix, key_hash) VALUES
  ('a0d17000-0000-4000-8000-0000000000c1', 'a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-000000000001', false, 'mk_t1', 'h1'),
  ('a0d17000-0000-4000-8000-0000000000c2', NULL, 'a0d17000-0000-4000-8000-000000000005', true, 'mk_t2', 'h2'),
  ('a0d17000-0000-4000-8000-0000000000c3', 'a0d17000-0000-4000-8000-0000000000e3', 'a0d17000-0000-4000-8000-000000000001', false, 'mk_t3', 'h3');

-- ─── 1. Append-only for service_role ───────────────────────────────────────
SET LOCAL ROLE service_role;
INSERT INTO public.audit_logs (project_id, actor_id, actor_type, action, resource_type, metadata, created_at) VALUES
  ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-000000000001', 'user', 'api_key.created', 'project_api_key', '{"step":1}', '2020-01-01T00:00:00Z');
INSERT INTO public.audit_logs (project_id, actor_id, actor_type, action, resource_type, metadata) VALUES
  ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-000000000001', 'user', 'settings.updated', 'project', '{"step":2}'),
  ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-000000000002', 'user', 'org.member_role_changed', 'organization_member', '{"step":3}');

DO $$
DECLARE
  v_refused boolean;
BEGIN
  v_refused := false;
  BEGIN
    UPDATE public.audit_logs SET action = 'nothing.happened' WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1';
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'UPDATE on audit_logs as service_role must be refused'; END IF;

  v_refused := false;
  BEGIN
    DELETE FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1';
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'DELETE on audit_logs as service_role must be refused'; END IF;

  v_refused := false;
  BEGIN
    TRUNCATE public.audit_logs;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'TRUNCATE on audit_logs as service_role must be refused'; END IF;

  v_refused := false;
  BEGIN
    DELETE FROM public.mcp_tool_invocations;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'DELETE on mcp_tool_invocations as service_role must be refused'; END IF;

  -- A writer cannot backdate a row.
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1'
              AND created_at < now() - interval '1 minute') THEN
    RAISE EXCEPTION 'created_at must be the server time, not the writer''s';
  END IF;
END $$;
RESET ROLE;

-- The trigger holds even for the table owner, not only through grants.
DO $$
DECLARE
  v_msg text := '';
BEGIN
  BEGIN
    UPDATE public.audit_logs SET metadata = '{}' WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1';
  EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
  END;
  IF v_msg NOT LIKE 'append_only:%' THEN RAISE EXCEPTION 'the owner''s UPDATE must hit the append-only trigger, got "%"', v_msg; END IF;

  v_msg := '';
  BEGIN
    TRUNCATE public.mcp_tool_invocations;
  EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
  END;
  IF v_msg NOT LIKE 'append_only:%' THEN RAISE EXCEPTION 'TRUNCATE on the MCP log must hit the trigger, got "%"', v_msg; END IF;

  v_msg := '';
  BEGIN
    TRUNCATE public.audit_logs;
  EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
  END;
  IF v_msg NOT LIKE 'append_only:%' THEN RAISE EXCEPTION 'TRUNCATE must hit the append-only trigger, got "%"', v_msg; END IF;
END $$;

-- ─── 2. Deleting a project keeps its records ──────────────────────────────
SET LOCAL ROLE service_role;
INSERT INTO public.mcp_tool_invocations (api_key_id, tool_name, scope, transport, status, duration_ms)
VALUES ('a0d17000-0000-4000-8000-0000000000c3', 'dispatch_fix', 'mcp:write', 'hosted', 'ok', 12);
INSERT INTO public.audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata) VALUES
  ('a0d17000-0000-4000-8000-0000000000e3', 'a0d17000-0000-4000-8000-000000000001', 'user', 'project.deleted', 'project',
   'a0d17000-0000-4000-8000-0000000000e3', '{"slug":"audit-doomed"}');
RESET ROLE;

DELETE FROM public.projects WHERE id = 'a0d17000-0000-4000-8000-0000000000e3';

DO $$
DECLARE
  v_row public.audit_logs;
  v_mcp public.mcp_tool_invocations;
  v_msg text := '';
BEGIN
  BEGIN
    DELETE FROM public.mcp_tool_invocations WHERE api_key_id = 'a0d17000-0000-4000-8000-0000000000c3';
  EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
  END;
  IF v_msg NOT LIKE 'append_only:%' THEN RAISE EXCEPTION 'the owner''s DELETE on an MCP call row must hit the trigger, got "%"', v_msg; END IF;

  SELECT * INTO v_row FROM public.audit_logs
   WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e3' AND action = 'project.deleted';
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'the project.deleted row must survive the project delete'; END IF;
  IF v_row.project_name IS DISTINCT FROM 'Doomed' OR v_row.organization_id IS DISTINCT FROM 'a0d17000-0000-4000-8000-0000000000f1' THEN
    RAISE EXCEPTION 'a surviving row keeps the project name and organization (got %, %)', v_row.project_name, v_row.organization_id;
  END IF;

  SELECT * INTO v_mcp FROM public.mcp_tool_invocations WHERE api_key_id = 'a0d17000-0000-4000-8000-0000000000c3';
  IF v_mcp.id IS NULL THEN RAISE EXCEPTION 'MCP call rows must survive the project delete'; END IF;
  IF v_mcp.project_id IS DISTINCT FROM 'a0d17000-0000-4000-8000-0000000000e3' OR v_mcp.project_name IS DISTINCT FROM 'Doomed' THEN
    RAISE EXCEPTION 'a project-bound key attributes its call to the project (got %, %)', v_mcp.project_id, v_mcp.project_name;
  END IF;
  IF NOT (SELECT intact FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e3')) THEN
    RAISE EXCEPTION 'a deleted project''s chain still verifies';
  END IF;
END $$;

-- ─── 3. Hash chain: verifies, and catches each kind of tampering ───────────
DO $$
DECLARE
  v record;
  v_got text;
BEGIN
  SELECT * INTO v FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1');
  IF NOT v.intact OR v.rows_checked <> 3 OR v.first_seq <> 1 OR v.last_seq <> 3 THEN
    RAISE EXCEPTION 'fresh chain must verify: %', row_to_json(v);
  END IF;

  -- Each case changes a row the way only a superuser can (triggers off),
  -- checks what verify reports, then rolls the change back.
  FOR v_got IN
    SELECT unnest(ARRAY[
      'update public.audit_logs set metadata = ''{"step":"edited"}'' where project_id = ''a0d17000-0000-4000-8000-0000000000e1'' and chain_seq = 2|row_changed:2',
      'update public.audit_logs set created_at = created_at - interval ''1 day'' where project_id = ''a0d17000-0000-4000-8000-0000000000e1'' and chain_seq = 1|row_changed:1',
      'update public.audit_logs set metadata = ''{"step":"edited"}'', row_hash = repeat(''f'', 64) where project_id = ''a0d17000-0000-4000-8000-0000000000e1'' and chain_seq = 2|row_changed:2',
      'delete from public.audit_logs where project_id = ''a0d17000-0000-4000-8000-0000000000e1'' and chain_seq = 2|missing_rows:2',
      'delete from public.audit_logs where project_id = ''a0d17000-0000-4000-8000-0000000000e1'' and chain_seq = 3|missing_latest_rows:3'
    ])
  LOOP
    BEGIN
      SET LOCAL session_replication_role = replica;
      EXECUTE split_part(v_got, '|', 1);
      SET LOCAL session_replication_role = origin;
      SELECT * INTO v FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1');
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'undo|' || coalesce(v.problem, 'none') || ':' || coalesce(v.problem_seq::text, '-');
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'undo|' || split_part(v_got, '|', 2) THEN
        RAISE EXCEPTION 'tamper "%" must be reported as %, verify said %', split_part(v_got, '|', 1), split_part(v_got, '|', 2), SQLERRM;
      END IF;
    END;
  END LOOP;

  -- An attacker who also rewrites the row's hash breaks the next link.
  BEGIN
    SET LOCAL session_replication_role = replica;
    UPDATE public.audit_logs a SET metadata = '{"step":"edited"}' WHERE a.project_id = 'a0d17000-0000-4000-8000-0000000000e1' AND a.chain_seq = 2;
    UPDATE public.audit_logs a SET row_hash = public.audit_log_row_hash(a) WHERE a.project_id = 'a0d17000-0000-4000-8000-0000000000e1' AND a.chain_seq = 2;
    SET LOCAL session_replication_role = origin;
    SELECT * INTO v FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1');
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'undo|' || coalesce(v.problem, 'none') || ':' || coalesce(v.problem_seq::text, '-');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'undo|broken_link:3' THEN RAISE EXCEPTION 'a rehashed edit must break the next link, verify said %', SQLERRM; END IF;
  END;

  SELECT * INTO v FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1');
  IF NOT v.intact THEN RAISE EXCEPTION 'every tamper case was rolled back, so the chain verifies again: %', row_to_json(v); END IF;
END $$;

-- ─── 4. Who can read ───────────────────────────────────────────────────────
SET LOCAL ROLE service_role;
INSERT INTO public.mcp_tool_invocations (api_key_id, tool_name, transport, status, duration_ms) VALUES
  ('a0d17000-0000-4000-8000-0000000000c1', 'get_report', 'hosted', 'ok', 5),
  ('a0d17000-0000-4000-8000-0000000000c2', 'list_reports', 'stdio', 'ok', 7);
RESET ROLE;

CREATE TEMP TABLE audit_trail_seen (who text, audit_rows bigint, mcp_rows bigint) ON COMMIT DROP;
GRANT ALL ON audit_trail_seen TO authenticated;

DO $$
DECLARE
  v_user record;
BEGIN
  FOR v_user IN SELECT * FROM (VALUES
    ('owner', 'a0d17000-0000-4000-8000-000000000001'),
    ('admin', 'a0d17000-0000-4000-8000-000000000002'),
    ('member', 'a0d17000-0000-4000-8000-000000000003'),
    ('stranger', 'a0d17000-0000-4000-8000-000000000004'),
    ('keyowner', 'a0d17000-0000-4000-8000-000000000005')) AS t(who, uid)
  LOOP
    PERFORM set_config('request.jwt.claim.sub', v_user.uid, true);
    SET LOCAL ROLE authenticated;
    INSERT INTO audit_trail_seen
    SELECT v_user.who,
           (SELECT count(*) FROM public.audit_logs WHERE project_id IN ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-0000000000e3')),
           (SELECT count(*) FROM public.mcp_tool_invocations WHERE api_key_id IN ('a0d17000-0000-4000-8000-0000000000c1', 'a0d17000-0000-4000-8000-0000000000c2', 'a0d17000-0000-4000-8000-0000000000c3'));
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

DO $$
DECLARE
  v_expected text := 'admin:4:2,keyowner:0:1,member:0:0,owner:4:2,stranger:0:0';
  v_got text;
BEGIN
  SELECT string_agg(who || ':' || audit_rows || ':' || mcp_rows, ',' ORDER BY who) INTO v_got FROM audit_trail_seen;
  -- owner/admin: 3 rows on Kept + the deleted project's row; MCP: Kept + Doomed.
  -- keyowner: only the calls of their own account key.
  IF v_got <> v_expected THEN RAISE EXCEPTION 'readers: expected %, got %', v_expected, v_got; END IF;
END $$;

DO $$
DECLARE
  v_refused boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', 'a0d17000-0000-4000-8000-000000000001', true);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO public.audit_logs (project_id, actor_id, actor_type, action, resource_type)
    VALUES ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-000000000001', 'user', 'forged', 'x');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'a signed-in user must not write audit rows'; END IF;

  v_refused := false;
  BEGIN
    PERFORM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'audit_log_verify is for the service role only'; END IF;
  RESET ROLE;

  v_refused := false;
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.audit_log_prune('a0d17000-0000-4000-8000-0000000000e1', now() - interval '400 days', 'x');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'the service role must not be able to prune audit rows'; END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

-- ─── 5. Retention: the only deleters ───────────────────────────────────────
SET LOCAL ROLE service_role;
INSERT INTO public.audit_logs (project_id, actor_id, actor_type, action, resource_type, metadata)
SELECT 'a0d17000-0000-4000-8000-0000000000e2', 'a0d17000-0000-4000-8000-000000000001', 'user', 'settings.updated', 'project', jsonb_build_object('n', g)
  FROM generate_series(1, 5) g;
RESET ROLE;

DO $$
DECLARE
  r public.audit_logs;
  v_prev text := repeat('0', 64);
  v record;
  v_removed bigint;
  v_msg text := '';
BEGIN
  -- Make rows 1-3 old and reseal the chain, as if written 800 days ago.
  SET LOCAL session_replication_role = replica;
  UPDATE public.audit_logs SET created_at = now() - interval '800 days'
   WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e2' AND chain_seq <= 3;
  FOR r IN SELECT * FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e2' ORDER BY chain_seq LOOP
    r.prev_hash := v_prev;
    UPDATE public.audit_logs SET prev_hash = v_prev, row_hash = public.audit_log_row_hash(r) WHERE id = r.id;
    v_prev := public.audit_log_row_hash(r);
  END LOOP;
  UPDATE public.audit_chain_heads SET last_hash = v_prev WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e2';
  SET LOCAL session_replication_role = origin;
  IF NOT (SELECT intact FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e2')) THEN
    RAISE EXCEPTION 'resealed fixture chain must verify';
  END IF;

  BEGIN
    PERFORM public.audit_log_prune('a0d17000-0000-4000-8000-0000000000e2', now() - interval '30 days', 'test');
  EXCEPTION WHEN raise_exception THEN v_msg := SQLERRM;
  END;
  IF v_msg NOT LIKE '%at least 365 days%' THEN RAISE EXCEPTION 'pruning under 365 days must be refused, got "%"', v_msg; END IF;

  v_removed := public.audit_log_prune('a0d17000-0000-4000-8000-0000000000e2', now() - interval '500 days', 'test');
  IF v_removed <> 3 THEN RAISE EXCEPTION 'prune removes the 3 old rows, removed %', v_removed; END IF;

  SELECT * INTO v FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e2');
  IF NOT v.intact OR v.pruned_through_seq <> 3 OR v.first_seq <> 4 OR v.rows_checked <> 3 THEN
    RAISE EXCEPTION 'after a prune the chain verifies from the checkpoint: %', row_to_json(v);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e2'
                  AND action = 'audit.pruned' AND (metadata ->> 'rows_removed')::int = 3) THEN
    RAISE EXCEPTION 'a prune writes its own audit row';
  END IF;

  -- Legal hold wins.
  -- A hold needs a reason and a review date within 6 months (20261212600000).
  INSERT INTO public.project_retention_policies (project_id, legal_hold, legal_hold_reason, legal_hold_review_at)
  VALUES ('a0d17000-0000-4000-8000-0000000000e2', true, 'audit trail test', current_date + 30);
  SET LOCAL session_replication_role = replica;
  UPDATE public.audit_logs SET created_at = now() - interval '800 days'
   WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e2' AND chain_seq = 4;
  SET LOCAL session_replication_role = origin;
  IF public.audit_log_prune('a0d17000-0000-4000-8000-0000000000e2', now() - interval '500 days', 'test') <> 0 THEN
    RAISE EXCEPTION 'nothing is pruned under legal hold';
  END IF;

  -- The daily retention cron runs and never takes audit rows under 365 days.
  INSERT INTO public.project_retention_policies (project_id, audit_retention_days)
  VALUES ('a0d17000-0000-4000-8000-0000000000e1', 30);
  IF EXISTS (SELECT 1 FROM public.mushi_apply_retention() m WHERE m.table_name = 'audit_logs' AND m.deleted_rows > 0) THEN
    RAISE EXCEPTION 'a 30-day audit policy must not delete recent audit rows';
  END IF;
  IF (SELECT count(*) FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1') <> 3 THEN
    RAISE EXCEPTION 'Kept still has its 3 audit rows after the retention cron';
  END IF;
END $$;

-- MCP log retention: default 400 days, the organization's own setting, legal hold.
DO $$
DECLARE
  v_left text;
BEGIN
  UPDATE public.organizations SET mcp_log_retention_days = 30 WHERE id = 'a0d17000-0000-4000-8000-0000000000f1';
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.mcp_tool_invocations (project_id, organization_id, api_key_id, key_owner_user_id, tool_name, transport, status, duration_ms, request_id, created_at) VALUES
    ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-0000000000f1', NULL, NULL, 't', 'hosted', 'ok', 1, 'org30-old', now() - interval '60 days'),
    ('a0d17000-0000-4000-8000-0000000000e1', 'a0d17000-0000-4000-8000-0000000000f1', NULL, NULL, 't', 'hosted', 'ok', 1, 'org30-new', now() - interval '10 days'),
    (NULL, NULL, 'a0d17000-0000-4000-8000-0000000000c2', 'a0d17000-0000-4000-8000-000000000005', 't', 'hosted', 'ok', 1, 'nokey-old', now() - interval '500 days'),
    (NULL, NULL, 'a0d17000-0000-4000-8000-0000000000c2', 'a0d17000-0000-4000-8000-000000000005', 't', 'hosted', 'ok', 1, 'nokey-new', now() - interval '300 days'),
    ('a0d17000-0000-4000-8000-0000000000e2', 'a0d17000-0000-4000-8000-0000000000f1', NULL, NULL, 't', 'hosted', 'ok', 1, 'hold-old', now() - interval '500 days');
  SET LOCAL session_replication_role = origin;

  PERFORM * FROM public.prune_mcp_tool_invocations_audited();

  SELECT string_agg(request_id, ',' ORDER BY request_id) INTO v_left
    FROM public.mcp_tool_invocations WHERE request_id IN ('org30-old', 'org30-new', 'nokey-old', 'nokey-new', 'hold-old');
  IF v_left <> 'hold-old,nokey-new,org30-new' THEN
    RAISE EXCEPTION 'MCP prune kept the wrong rows: %', v_left;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1' AND action = 'mcp_log.pruned') THEN
    RAISE EXCEPTION 'an MCP prune writes an audit row for the project';
  END IF;
  IF NOT (SELECT intact FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1')) THEN
    RAISE EXCEPTION 'the chain stays intact after the prune''s audit row';
  END IF;
END $$;

-- ─── 6. Every local agent run leaves a start and an end row ────────────────
INSERT INTO public.work_hosts (id, owner_user_id, api_key_id, host_id, hostname, platform)
VALUES ('a0d17000-0000-4000-8000-0000000000b1', 'a0d17000-0000-4000-8000-000000000001',
        'a0d17000-0000-4000-8000-0000000000c1', 'host-1', 'dev-box', 'linux');
INSERT INTO public.work_lanes (id, host_id, project_id, name, mode, concurrency, agent)
VALUES ('a0d17000-0000-4000-8000-0000000000b2', 'a0d17000-0000-4000-8000-0000000000b1',
        'a0d17000-0000-4000-8000-0000000000e1', 'lane-a', 'fix', 1, 'claude');

DO $$
DECLARE
  v_before bigint;
  v_meta jsonb;
BEGIN
  SELECT count(*) INTO v_before FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1';
  INSERT INTO public.work_claims (id, kind, lane_id, host_id, project_id, status, from_queue, lease_until, claimed_at)
  VALUES ('a0d17000-0000-4000-8000-0000000000b3', 'audit', 'a0d17000-0000-4000-8000-0000000000b2',
          'a0d17000-0000-4000-8000-0000000000b1', 'a0d17000-0000-4000-8000-0000000000e1', 'active', false,
          now() + interval '30 minutes', now() - interval '90 seconds');
  -- A lease renewal is not a new event.
  UPDATE public.work_claims SET lease_until = now() + interval '60 minutes' WHERE id = 'a0d17000-0000-4000-8000-0000000000b3';
  UPDATE public.work_claims
     SET status = 'done', outcome = 'failed', failure_kind = 'agent', detail = 'agent transcript text', finished_at = now()
   WHERE id = 'a0d17000-0000-4000-8000-0000000000b3';

  IF (SELECT count(*) FROM public.audit_logs WHERE project_id = 'a0d17000-0000-4000-8000-0000000000e1') <> v_before + 2 THEN
    RAISE EXCEPTION 'a local run writes exactly two audit rows (start, end)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.audit_logs
                  WHERE action = 'agent_run.started' AND resource_id = 'a0d17000-0000-4000-8000-0000000000b3'
                    AND actor_id = 'a0d17000-0000-4000-8000-000000000001' AND metadata->>'host' = 'dev-box'
                    AND metadata->>'agent' = 'claude' AND metadata->>'kind' = 'audit') THEN
    RAISE EXCEPTION 'the start row names the run, host, agent and the host owner';
  END IF;
  SELECT metadata INTO v_meta FROM public.audit_logs
   WHERE action = 'agent_run.finished' AND resource_id = 'a0d17000-0000-4000-8000-0000000000b3';
  IF v_meta IS NULL OR v_meta->>'outcome' <> 'failed' OR v_meta->>'failure_kind' <> 'agent'
     OR (v_meta->>'duration_seconds')::int < 90 THEN
    RAISE EXCEPTION 'the end row records outcome and duration: %', v_meta;
  END IF;
  IF v_meta::text LIKE '%transcript%' THEN
    RAISE EXCEPTION 'the end row never carries the worker''s free-text detail';
  END IF;
  IF NOT (SELECT intact FROM public.audit_log_verify('a0d17000-0000-4000-8000-0000000000e1')) THEN
    RAISE EXCEPTION 'run rows are sealed in the chain';
  END IF;

  -- No run starts without its record: with the audit insert refused, the claim fails.
  ALTER TABLE public.audit_logs ADD CONSTRAINT audit_trail_test_refuse CHECK (action <> 'agent_run.started') NOT VALID;
  BEGIN
    INSERT INTO public.work_claims (id, kind, lane_id, host_id, project_id, status, from_queue, lease_until, claimed_at)
    VALUES ('a0d17000-0000-4000-8000-0000000000b4', 'audit', 'a0d17000-0000-4000-8000-0000000000b2',
            'a0d17000-0000-4000-8000-0000000000b1', 'a0d17000-0000-4000-8000-0000000000e1', 'active', false,
            now() + interval '30 minutes', now());
    RAISE EXCEPTION 'claim_without_record';
  EXCEPTION
    WHEN check_violation THEN NULL;
    WHEN raise_exception THEN
      IF SQLERRM = 'claim_without_record' THEN RAISE EXCEPTION 'a claim must fail when its audit row cannot be written'; END IF;
      RAISE;
  END;
  ALTER TABLE public.audit_logs DROP CONSTRAINT audit_trail_test_refuse;
  IF EXISTS (SELECT 1 FROM public.work_claims WHERE id = 'a0d17000-0000-4000-8000-0000000000b4') THEN
    RAISE EXCEPTION 'the refused claim must not exist';
  END IF;
END $$;

ROLLBACK;

\echo audit_trail.test.sql: all checks passed
