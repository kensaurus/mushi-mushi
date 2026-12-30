-- Read-path contract for 20261202260000_prompt_and_cross_app_reads.sql.
-- Run with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -f packages/server/supabase/tests/prompt_and_cross_app_reads.test.sql
--
-- Pins:
--   * prompt_versions answers neither anon nor authenticated directly — not a
--     signed-in user with no project, not a project owner. Server code
--     (service_role) still reads it; the console goes through Prompt Lab.
--   * mushi_get_my_cross_app_reports returns the tester's own reports, with
--     no app_domain and no other project's API-key data, and tolerates bad
--     paging input. Callers who are not testers get not_a_tester.

BEGIN;

DO $$
DECLARE
  v_owner    uuid := gen_random_uuid();
  v_tester   uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_org      uuid := gen_random_uuid();
  v_proj_a   uuid := gen_random_uuid();
  v_proj_b   uuid := gen_random_uuid();
  v_tid      uuid := gen_random_uuid();
  v_mine     uuid := gen_random_uuid();
  v_count    integer;
  v_result   jsonb;
  v_denied   boolean;
BEGIN
  INSERT INTO auth.users(id, email) VALUES
    (v_owner,    'owner@example.test'),
    (v_tester,   'tester@example.test'),
    (v_outsider, 'outsider@example.test');

  INSERT INTO public.organizations(id, slug, name, owner_id, plan_id)
  VALUES (v_org, 'test-org-reads', 'Read Path Test Org', v_owner, 'pro');

  INSERT INTO public.projects(id, slug, name, owner_id, organization_id) VALUES
    (v_proj_a, 'reads-test-a', 'Reads Test A', v_owner, v_org),
    (v_proj_b, 'reads-test-b', 'Reads Test B', v_owner, v_org);

  INSERT INTO public.prompt_versions(project_id, stage, version, prompt_template) VALUES
    (NULL,     'stage1', 'reads-test-global', 'global default text'),
    (v_proj_a, 'stage1', 'reads-test-a',      'project a text');

  INSERT INTO public.project_api_keys(project_id, key_hash, key_prefix, is_active, last_seen_origin)
  VALUES (v_proj_b, 'reads-test-hash', 'mushi_readst', true, 'https://private-host.example.test');

  INSERT INTO public.mushi_testers(id, auth_user_id) VALUES (v_tid, v_tester);

  INSERT INTO public.reports(id, project_id, description, reporter_token_hash, tester_id) VALUES
    (v_mine,            v_proj_b, 'my report',      'reads-test-token-1', v_tid),
    (gen_random_uuid(), v_proj_b, 'someone else',   'reads-test-token-2', NULL);

  -- ── Grants: neither client role can read prompt_versions ────────────────
  IF has_table_privilege('authenticated', 'public.prompt_versions', 'SELECT')
     OR has_table_privilege('anon', 'public.prompt_versions', 'SELECT') THEN
    RAISE EXCEPTION 'prompt_versions must not be selectable by anon or authenticated';
  END IF;
  -- Every table has the restrictive second_step_required policy (20261218350000).
  -- It can only take rows away, so only a permissive policy opens the table.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'prompt_versions'
             AND permissive = 'PERMISSIVE'
             AND (roles && ARRAY['anon','authenticated','public']::name[])) THEN
    RAISE EXCEPTION 'prompt_versions must have no permissive anon/authenticated policy';
  END IF;

  -- ── A signed-in user with no project cannot read prompts ───────────────
  PERFORM set_config('request.jwt.claim.sub', v_outsider::text, true);
  PERFORM set_config('role', 'authenticated', true);
  v_denied := false;
  BEGIN
    SELECT count(*) INTO v_count FROM public.prompt_versions;
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a denial on prompt_versions itself counts.
    v_denied := SQLERRM LIKE '%prompt_versions%';
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'outsider read % prompt_versions rows directly', v_count;
  END IF;

  -- ── Nor can a project owner (the console goes through Prompt Lab) ──────
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  v_denied := false;
  BEGIN
    SELECT count(*) INTO v_count FROM public.prompt_versions;
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a denial on prompt_versions itself counts.
    v_denied := SQLERRM LIKE '%prompt_versions%';
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'owner read % prompt_versions rows directly', v_count;
  END IF;

  -- ── Anon cannot read prompts ────────────────────────────────────────────
  PERFORM set_config('role', 'anon', true);
  v_denied := false;
  BEGIN
    SELECT count(*) INTO v_count FROM public.prompt_versions;
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a denial on prompt_versions itself counts.
    v_denied := SQLERRM LIKE '%prompt_versions%';
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'anon read % prompt_versions rows', v_count;
  END IF;

  -- ── Server code still reads every row ───────────────────────────────────
  PERFORM set_config('role', 'service_role', true);
  SELECT count(*) INTO v_count FROM public.prompt_versions WHERE version LIKE 'reads-test-%';
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'service_role expected 2 prompt rows, got %', v_count;
  END IF;

  -- ── Cross-app reports: own reports only, no other project's key data ───
  PERFORM set_config('request.jwt.claim.sub', v_tester::text, true);
  PERFORM set_config('role', 'authenticated', true);
  v_result := public.mushi_get_my_cross_app_reports(50, 0);
  IF (v_result->>'ok')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'tester call failed: %', v_result;
  END IF;
  IF jsonb_array_length(v_result->'reports') <> 1
     OR (v_result->'reports'->0->>'id')::uuid <> v_mine THEN
    RAISE EXCEPTION 'tester expected only their own report, got %', v_result;
  END IF;
  IF (v_result->'reports'->0) ? 'app_domain' THEN
    RAISE EXCEPTION 'app_domain must not be returned: %', v_result;
  END IF;
  IF v_result::text LIKE '%private-host.example.test%' THEN
    RAISE EXCEPTION 'another project''s key origin leaked: %', v_result;
  END IF;

  -- Bad paging input does not error.
  v_result := public.mushi_get_my_cross_app_reports(-5, -1);
  IF (v_result->>'ok')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'negative paging failed: %', v_result;
  END IF;

  -- A signed-in user who is not a tester gets nothing.
  PERFORM set_config('request.jwt.claim.sub', v_outsider::text, true);
  v_result := public.mushi_get_my_cross_app_reports(50, 0);
  IF v_result->>'error' IS DISTINCT FROM 'not_a_tester'
     OR jsonb_array_length(v_result->'reports') <> 0 THEN
    RAISE EXCEPTION 'non-tester expected not_a_tester, got %', v_result;
  END IF;

  PERFORM set_config('role', 'postgres', true);
  IF has_function_privilege('anon', 'public.mushi_get_my_cross_app_reports(integer, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not execute mushi_get_my_cross_app_reports';
  END IF;

  RAISE NOTICE 'prompt_and_cross_app_reads: all checks passed';
END
$$;

ROLLBACK;
