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

ROLLBACK;
