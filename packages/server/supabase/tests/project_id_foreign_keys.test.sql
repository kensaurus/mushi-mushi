-- Project foreign keys (migration 20261222130000).
-- Run manually with a local Supabase DB after migrations:
--   supabase db reset && psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/supabase/tests/project_id_foreign_keys.test.sql
--
-- Deleting a project with health history works, and takes its daily counts and
-- its group membership with it. Another project keeps its own.

BEGIN;

DO $$
DECLARE
  v_owner uuid := gen_random_uuid();
  v_org uuid := gen_random_uuid();
  v_gone uuid := gen_random_uuid();
  v_stays uuid := gen_random_uuid();
  v_group uuid := gen_random_uuid();
  v_refused boolean := false;
BEGIN
  IF (SELECT count(*) FROM pg_constraint
       WHERE conname IN ('integration_health_daily_project_id_fkey', 'project_group_members_project_id_fkey')
         AND contype = 'f' AND confrelid = 'public.projects'::regclass AND confdeltype = 'c' AND convalidated) <> 2 THEN
    RAISE EXCEPTION 'both tables need a validated foreign key to projects that cascades';
  END IF;

  INSERT INTO auth.users(id, email) VALUES (v_owner, 'project-fk@example.test');
  INSERT INTO public.organizations(id, slug, name, owner_id, plan_id)
  VALUES (v_org, 'test-org-project-fk', 'Project FK Test Org', v_owner, 'free_cloud');
  INSERT INTO public.projects(id, name, slug, owner_id, organization_id)
  VALUES (v_gone, 'Goes', 'test-project-fk-gone', v_owner, v_org), (v_stays, 'Stays', 'test-project-fk-stays', v_owner, v_org);
  INSERT INTO public.project_groups(id, organization_id, name, slug) VALUES (v_group, v_org, 'Group', 'test-group-fk');
  INSERT INTO public.project_group_members(group_id, project_id, organization_id) VALUES (v_group, v_gone, v_org), (v_group, v_stays, v_org);
  -- Two days and two kinds, so the trigger has several groups to write.
  INSERT INTO public.integration_health_history(project_id, kind, status, checked_at)
  SELECT p, k, s, now() - d * interval '1 day'
    FROM unnest(ARRAY[v_gone, v_stays]) p, unnest(ARRAY['sentry', 'github']) k, unnest(ARRAY['ok', 'down']) s, unnest(ARRAY[0, 1]) d;
  IF (SELECT sum(total_count) FROM public.integration_health_daily WHERE project_id = v_gone) IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'the history must be counted per day before the delete';
  END IF;

  -- Pruning old history of a project that stays still lowers its counts.
  DELETE FROM public.integration_health_history WHERE project_id = v_stays AND kind = 'github';
  IF (SELECT sum(total_count) FROM public.integration_health_daily WHERE project_id = v_stays) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'deleting history of a project that stays must lower its daily counts';
  END IF;

  DELETE FROM public.projects WHERE id = v_gone;
  IF EXISTS (SELECT 1 FROM public.integration_health_history WHERE project_id = v_gone)
     OR EXISTS (SELECT 1 FROM public.integration_health_daily WHERE project_id = v_gone)
     OR EXISTS (SELECT 1 FROM public.project_group_members WHERE project_id = v_gone) THEN
    RAISE EXCEPTION 'a deleted project must take its history, its daily counts and its group membership with it';
  END IF;
  IF (SELECT sum(total_count) FROM public.integration_health_daily WHERE project_id = v_stays) IS DISTINCT FROM 4
     OR NOT EXISTS (SELECT 1 FROM public.project_group_members WHERE project_id = v_stays) THEN
    RAISE EXCEPTION 'the other project must keep its rows';
  END IF;

  BEGIN
    INSERT INTO public.integration_health_daily(project_id, kind, day) VALUES (gen_random_uuid(), 'sentry', current_date);
  EXCEPTION WHEN foreign_key_violation THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'a daily row must not name a project that does not exist';
  END IF;
END;
$$;

ROLLBACK;
