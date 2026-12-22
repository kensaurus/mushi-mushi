-- Tenant project foreign keys (migration 20261218110100).
-- Run manually with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/tenant_project_fkeys.test.sql
--
-- This file was not run in the agent environment: no database, Docker, or secrets.
--
-- Pins:
--   * integration_health_daily.project_id and project_group_members.project_id
--     each have a validated foreign key to public.projects(id) ON DELETE CASCADE.
--   * mcp_tool_invocations still has no project foreign key (ADR 0090).
--   * The composite (project_id, organization_id) key on project_group_members stays.
--   * Deleting a project that has integration_health_history rows succeeds and
--     leaves no integration_health_daily row for that project.

BEGIN;

DO $$
DECLARE
  v_ok boolean;
BEGIN
  SELECT exists (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'integration_health_daily_project_id_fkey'
       AND conrelid = 'public.integration_health_daily'::regclass
       AND confrelid = 'public.projects'::regclass
       AND contype = 'f'
       AND confdeltype = 'c'
       AND convalidated
       AND pg_get_constraintdef(oid) ~ 'FOREIGN KEY \(project_id\) REFERENCES (public\.)?projects\(id\)'
  ) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'integration_health_daily_project_id_fkey is missing, unvalidated, or does not cascade';
  END IF;

  SELECT exists (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'project_group_members_project_id_fkey'
       AND conrelid = 'public.project_group_members'::regclass
       AND confrelid = 'public.projects'::regclass
       AND contype = 'f'
       AND confdeltype = 'c'
       AND convalidated
       AND pg_get_constraintdef(oid) ~ 'FOREIGN KEY \(project_id\) REFERENCES (public\.)?projects\(id\)'
  ) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'project_group_members_project_id_fkey is missing, unvalidated, or does not cascade';
  END IF;

  SELECT exists (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.project_group_members'::regclass
       AND contype = 'f'
       AND pg_get_constraintdef(oid) ~ 'FOREIGN KEY \(project_id, organization_id\) REFERENCES (public\.)?projects\(id, organization_id\)'
  ) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'project_group_members lost its composite (project_id, organization_id) foreign key';
  END IF;

  SELECT exists (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.mcp_tool_invocations'::regclass
       AND contype = 'f'
       AND confrelid = 'public.projects'::regclass
  ) INTO v_ok;
  IF v_ok THEN
    RAISE EXCEPTION 'mcp_tool_invocations must stay without a project foreign key';
  END IF;
END $$;

DO $$
DECLARE
  v_owner uuid := gen_random_uuid();
  v_org uuid := gen_random_uuid();
  v_project uuid := gen_random_uuid();
  v_daily integer;
BEGIN
  INSERT INTO auth.users(id, email) VALUES (v_owner, 'tenant-fk-owner@example.test');
  INSERT INTO public.organizations(id, slug, name, owner_id, plan_id)
  VALUES (v_org, 'test-org-tenant-fk', 'Tenant FK Test Org', v_owner, 'pro');
  INSERT INTO public.projects(id, slug, name, owner_id, organization_id)
  VALUES (v_project, 'tenant-fk-test-project', 'Tenant FK Test Project', v_owner, v_org);

  INSERT INTO public.integration_health_history (project_id, kind, status, source)
  VALUES (v_project, 'github', 'ok', 'manual');

  SELECT count(*) INTO v_daily
    FROM public.integration_health_daily
   WHERE project_id = v_project;
  IF v_daily < 1 THEN
    RAISE EXCEPTION 'expected a daily health row after inserting history for the test project';
  END IF;

  DELETE FROM public.projects WHERE id = v_project;

  IF EXISTS (SELECT 1 FROM public.projects WHERE id = v_project) THEN
    RAISE EXCEPTION 'project delete failed';
  END IF;

  SELECT count(*) INTO v_daily
    FROM public.integration_health_daily
   WHERE project_id = v_project;
  IF v_daily <> 0 THEN
    RAISE EXCEPTION 'integration_health_daily still has % rows after the project was deleted', v_daily;
  END IF;
END $$;

ROLLBACK;
