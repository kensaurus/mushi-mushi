-- A renamed GitHub repository moves in every table that decides something (migration 20261227140000, ADR 0165).
-- Run manually with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -f packages/server/supabase/tests/repo_identity.test.sql
--
-- Four apps: "d" is renamed there and back. "a" and "b" share one repository and one installation, "c" bound
-- the same name under another installation. Only the first two may move.

BEGIN;
SET LOCAL session_replication_role = replica;

INSERT INTO public.projects (id, name, slug, organization_id) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'a', 'repo-identity-a', '00000000-0000-4000-8000-0000000000f1'),
  ('00000000-0000-4000-8000-0000000000b1', 'b', 'repo-identity-b', '00000000-0000-4000-8000-0000000000f1'),
  ('00000000-0000-4000-8000-0000000000c1', 'c', 'repo-identity-c', '00000000-0000-4000-8000-0000000000f2'),
  ('00000000-0000-4000-8000-0000000000d9', 'd', 'repo-identity-d', '00000000-0000-4000-8000-0000000000f1');
INSERT INTO public.project_repos (id, project_id, repo_url, role, is_primary, indexing_enabled, github_app_installation_id, github_repo_id) VALUES
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a1', 'https://github.com/Acme/sh_op', 'monorepo', true, true, 5, 101),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000a1', 'https://github.com/acme/sh_op-two', 'monorepo', false, true, 5, NULL),
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000b1', 'https://github.com/acme/sh_op', 'monorepo', true, true, 5, NULL),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000c1', 'https://github.com/acme/sh_op', 'monorepo', true, true, 9, NULL);
INSERT INTO public.project_settings (project_id, github_repo_url, codebase_repo_url) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'https://github.com/acme/sh_op.git', 'https://github.com/acme/sh_op-two'),
  ('00000000-0000-4000-8000-0000000000c1', 'https://github.com/acme/sh_op', NULL);
INSERT INTO public.project_integrations (project_id, integration_type, config) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'github', '{"owner": "Acme", "repo": "sh_op", "repo_url": "https://github.com/acme/sh_op", "label": "bug"}');
-- One report per fix: a foreign key is checked again when a row of the same transaction changes.
INSERT INTO public.reports (id, project_id, description, category, status, environment, reporter_token_hash)
SELECT ('00000000-0000-4000-8000-0000000000e' || n)::uuid, '00000000-0000-4000-8000-0000000000a1', 'of a fix', 'bug', 'new', '{}', 'x' FROM generate_series(2, 7) n;
INSERT INTO public.fix_attempts (id, report_id, project_id, agent, status, pr_url, pr_state, merged_at, created_at) VALUES
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/acme/sh_op/pull/7', 'open', NULL, now()),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/acme/sh_op/pull/6', 'merged', now(), now()),
  -- Two spellings of one address: the newer row takes the new one.
  ('00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000e4', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/Acme/sh_op/pull/8', 'open', NULL, now() - interval '1 day'),
  ('00000000-0000-4000-8000-0000000000d4', '00000000-0000-4000-8000-0000000000e5', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/acme/sh_op/pull/8', 'open', NULL, now()),
  -- "_" is no wildcard, and a longer name is another repository.
  ('00000000-0000-4000-8000-0000000000d5', '00000000-0000-4000-8000-0000000000e6', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/acme/shxop/pull/9', 'open', NULL, now()),
  ('00000000-0000-4000-8000-0000000000d6', '00000000-0000-4000-8000-0000000000e7', '00000000-0000-4000-8000-0000000000a1', 'claude_code', 'completed', 'https://github.com/acme/sh_op-two/pull/9', 'open', NULL, now());
INSERT INTO public.reports (project_id, description, category, status, environment, reporter_token_hash, fix_pr_url) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'open', 'bug', 'fixing', '{}', 'x', 'https://github.com/acme/sh_op/pull/7'),
  ('00000000-0000-4000-8000-0000000000a1', 'done', 'bug', 'fixed', '{}', 'x', 'https://github.com/acme/sh_op/pull/6');
INSERT INTO public.pr_checks (project_id, repo, pr_number, head_sha, status, outcome) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'acme/sh_op', 7, repeat('a', 40), 'running', 'not_checked'),
  ('00000000-0000-4000-8000-0000000000a1', 'acme/store', 7, repeat('a', 40), 'running', 'not_checked'),
  ('00000000-0000-4000-8000-0000000000a1', 'acme/sh_op', 8, repeat('b', 40), 'running', 'not_checked'),
  ('00000000-0000-4000-8000-0000000000c1', 'acme/sh_op', 7, repeat('a', 40), 'running', 'not_checked');

SET LOCAL session_replication_role = origin;

DO $$
DECLARE
  n int;
  v text;
BEGIN
  -- Nobody but the service role.
  IF has_function_privilege('authenticated', 'public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid)', 'execute')
     OR has_function_privilege('anon', 'public.move_renamed_repository(bigint, bigint, text, text, uuid, uuid)', 'execute') THEN
    RAISE EXCEPTION 'only the service role may move a repository';
  END IF;

  -- Another installation: nothing.
  SELECT count(*) INTO n FROM public.move_renamed_repository(101, 77, 'acme/sh_op', 'acme/store');
  IF n <> 0 THEN RAISE EXCEPTION 'an installation without these rows moved % apps', n; END IF;

  SELECT count(*) INTO n FROM public.move_renamed_repository(101, 5, 'acme/sh_op', 'acme/store');
  IF n <> 2 THEN RAISE EXCEPTION 'both apps of the installation must move, got %', n; END IF;
  SELECT string_agg(repo_url || ' ' || coalesce(github_repo_id::text, '-') || ' ' || coalesce(former_names::text, '-'), ', ' ORDER BY id) INTO v
    FROM public.project_repos WHERE project_id::text LIKE '00000000-0000-4000-8000-0000000000_1';
  IF v <> 'https://github.com/acme/store 101 {acme/sh_op}, https://github.com/acme/sh_op-two - -, https://github.com/acme/store 101 {acme/sh_op}, https://github.com/acme/sh_op - -' THEN
    RAISE EXCEPTION 'project_repos: %', v;
  END IF;
  SELECT string_agg(github_repo_url || ' ' || coalesce(codebase_repo_url, '-'), ', ' ORDER BY project_id) INTO v
    FROM public.project_settings WHERE project_id::text LIKE '00000000-0000-4000-8000-0000000000_1';
  IF v <> 'https://github.com/acme/store https://github.com/acme/sh_op-two, https://github.com/acme/sh_op -' THEN
    RAISE EXCEPTION 'project_settings: %', v;
  END IF;
  SELECT config::text INTO v FROM public.project_integrations WHERE project_id = '00000000-0000-4000-8000-0000000000a1';
  IF v::jsonb <> '{"owner": "acme", "repo": "store", "repo_url": "https://github.com/acme/store", "label": "bug"}'::jsonb THEN
    RAISE EXCEPTION 'project_integrations: %', v;
  END IF;
  SELECT string_agg(right(id::text, 2) || ' ' || substr(pr_url, 20), ', ' ORDER BY id) INTO v
    FROM public.fix_attempts WHERE project_id = '00000000-0000-4000-8000-0000000000a1';
  IF v <> 'd1 acme/store/pull/7, d2 acme/sh_op/pull/6, d3 Acme/sh_op/pull/8, d4 acme/store/pull/8, d5 acme/shxop/pull/9, d6 acme/sh_op-two/pull/9' THEN
    RAISE EXCEPTION 'fix_attempts: %', v;
  END IF;
  SELECT string_agg(status || ' ' || substr(fix_pr_url, 20), ', ' ORDER BY status) INTO v
    FROM public.reports WHERE project_id = '00000000-0000-4000-8000-0000000000a1';
  IF v <> 'fixed acme/sh_op/pull/6, fixing acme/store/pull/7' THEN RAISE EXCEPTION 'reports: %', v; END IF;
  SELECT string_agg(repo || ' ' || pr_number, ', ' ORDER BY project_id, repo, pr_number) INTO v
    FROM public.pr_checks WHERE project_id::text LIKE '00000000-0000-4000-8000-0000000000_1';
  IF v <> 'acme/sh_op 7, acme/store 7, acme/store 8, acme/sh_op 7' THEN RAISE EXCEPTION 'pr_checks: %', v; END IF;
  SELECT count(*) INTO n FROM public.audit_logs WHERE action = 'repo.renamed' AND actor_type = 'system' AND metadata ->> 'to' = 'acme/store';
  IF n <> 2 THEN RAISE EXCEPTION 'one audit row per app, got %', n; END IF;

  -- The same delivery again.
  SELECT count(*) INTO n FROM public.move_renamed_repository(101, 5, 'acme/sh_op', 'acme/store');
  IF n <> 0 THEN RAISE EXCEPTION 'a repeat moved % apps', n; END IF;

  -- A second rename keeps both former names, and a change of case is no new name.
  PERFORM public.move_renamed_repository(101, 5, NULL, 'acme/market');
  PERFORM public.move_renamed_repository(101, 5, NULL, 'Acme/Market');
  SELECT repo_url || ' ' || former_names::text INTO v FROM public.project_repos WHERE id = '00000000-0000-4000-8000-0000000000a2';
  IF v <> 'https://github.com/Acme/Market {acme/sh_op,acme/store}' THEN RAISE EXCEPTION 'second rename: %', v; END IF;

  -- There and back: the name it has again is no former name.
  INSERT INTO public.project_repos (id, project_id, repo_url, role, is_primary, indexing_enabled, github_app_installation_id, github_repo_id)
  VALUES ('00000000-0000-4000-8000-0000000000da', '00000000-0000-4000-8000-0000000000d9', 'https://github.com/acme/first', 'monorepo', true, true, 5, 202);
  PERFORM public.move_renamed_repository(202, 5, NULL, 'acme/second');
  PERFORM public.move_renamed_repository(202, 5, NULL, 'acme/first');
  SELECT repo_url || ' ' || former_names::text INTO v FROM public.project_repos WHERE id = '00000000-0000-4000-8000-0000000000da';
  IF v <> 'https://github.com/acme/first {acme/second}' THEN RAISE EXCEPTION 'there and back: %', v; END IF;

  -- The row added by hand takes over what the old one had: the switch, every former name, and what was read.
  INSERT INTO public.project_repos (id, project_id, repo_url, role, is_primary, indexing_enabled, former_names)
  VALUES ('00000000-0000-4000-8000-0000000000db', '00000000-0000-4000-8000-0000000000d9', 'https://github.com/acme/third', 'monorepo', false, false, '{acme/zero,acme/second}');
  INSERT INTO public.project_codebase_index_files (project_id, repo_id, file_path, blob_sha) VALUES
    ('00000000-0000-4000-8000-0000000000d9', '00000000-0000-4000-8000-0000000000da', 'a.ts', 'old'),
    ('00000000-0000-4000-8000-0000000000d9', '00000000-0000-4000-8000-0000000000da', 'b.ts', 'old'),
    ('00000000-0000-4000-8000-0000000000d9', '00000000-0000-4000-8000-0000000000db', 'b.ts', 'new');
  UPDATE public.project_repos SET index_files_indexed = 2 WHERE id = '00000000-0000-4000-8000-0000000000da';
  PERFORM public.move_renamed_repository(202, 5, NULL, 'acme/third');
  SELECT string_agg(right(id::text, 2) || ' ' || is_primary || ' ' || indexing_enabled || ' ' || coalesce(former_names::text, '-'), ', ' ORDER BY id) INTO v
    FROM public.project_repos WHERE project_id = '00000000-0000-4000-8000-0000000000d9';
  IF v <> 'da false false {acme/second}, db true true {acme/zero,acme/second,acme/first}' THEN RAISE EXCEPTION 'taken over: %', v; END IF;
  SELECT string_agg(file_path || ' ' || blob_sha, ', ' ORDER BY file_path) INTO v
    FROM public.project_codebase_index_files WHERE repo_id = '00000000-0000-4000-8000-0000000000db';
  IF v <> 'a.ts old, b.ts new' THEN RAISE EXCEPTION 'files that were read: %', v; END IF;
  -- The retired row holds nothing, or the plan's file limit would count its files twice.
  SELECT count(*) INTO n FROM public.project_codebase_index_files WHERE repo_id = '00000000-0000-4000-8000-0000000000da';
  IF n <> 0 OR (SELECT index_files_indexed FROM public.project_repos WHERE id = '00000000-0000-4000-8000-0000000000da') IS NOT NULL THEN
    RAISE EXCEPTION 'the retired row still holds % files', n;
  END IF;

  -- A change of case alone is no rename in the audit log.
  SELECT count(*) INTO n FROM public.audit_logs WHERE action = 'repo.renamed' AND metadata ->> 'to' = 'Acme/Market';
  IF n <> 0 THEN RAISE EXCEPTION 'a change of case wrote % audit rows', n; END IF;

  -- Somebody added the new name by hand: that row goes on as the main one, once.
  INSERT INTO public.project_repos (id, project_id, repo_url, role, is_primary, indexing_enabled)
  VALUES ('00000000-0000-4000-8000-0000000000b3', '00000000-0000-4000-8000-0000000000b1', 'https://github.com/acme/bazaar', 'monorepo', false, true);
  PERFORM public.move_renamed_repository(101, 5, NULL, 'acme/bazaar');
  SELECT string_agg(repo_url || ' ' || is_primary || ' ' || indexing_enabled || ' ' || github_repo_id || ' ' || github_app_installation_id, ', ' ORDER BY id) INTO v
    FROM public.project_repos WHERE project_id = '00000000-0000-4000-8000-0000000000b1';
  IF v <> 'https://github.com/Acme/Market false false 101 5, https://github.com/acme/bazaar true true 101 5' THEN RAISE EXCEPTION 'added by hand: %', v; END IF;
  SELECT count(*) INTO n FROM public.move_renamed_repository(101, 5, NULL, 'acme/bazaar');
  IF n <> 0 THEN RAISE EXCEPTION 'a repeat after a row added by hand moved % apps', n; END IF;

  -- The next rename moves the row in use, not the retired one.
  PERFORM public.move_renamed_repository(101, 5, NULL, 'acme/forum');
  SELECT string_agg(repo_url || ' ' || is_primary || ' ' || indexing_enabled, ', ' ORDER BY id) INTO v
    FROM public.project_repos WHERE project_id = '00000000-0000-4000-8000-0000000000b1';
  IF v <> 'https://github.com/Acme/Market false false, https://github.com/acme/forum true true' THEN RAISE EXCEPTION 'after a retired row: %', v; END IF;

  -- A person connects it again after a move to another account: their app only.
  SELECT count(*) INTO n FROM public.move_renamed_repository(101, 12, NULL, 'other/bazaar', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1');
  IF n <> 1 THEN RAISE EXCEPTION 'connecting again must move this app only, got %', n; END IF;
  SELECT count(*) INTO n FROM public.audit_logs WHERE action = 'repo.renamed' AND actor_type = 'user' AND actor_id = '00000000-0000-4000-8000-0000000000e1';
  IF n <> 1 THEN RAISE EXCEPTION 'the audit row must name the person'; END IF;

  -- Without an installation and without an app nothing is proven.
  BEGIN
    PERFORM public.move_renamed_repository(101, NULL, 'acme/sh_op', 'acme/store');
    RAISE EXCEPTION 'accepted without an installation';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;

ROLLBACK;
\echo 'repo_identity: ok'
