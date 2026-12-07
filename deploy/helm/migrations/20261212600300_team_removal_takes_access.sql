-- =============================================================================
-- Migration: 20261212600300_team_removal_takes_access
-- Purpose:   MB-106 (lead, 2026-12-07). Removing someone from a team, their leaving it, or
--            their account closing ends their access to that team's apps in the same
--            transaction as the membership delete, whoever deletes the row. A demotion to
--            member or viewer ends what their keys and apps could do beyond that role.
--
-- What happens when a person (U) leaves team T, in the delete's own transaction:
--   * Apps U created in T move to T's owner (the "heir": T's owner, else T's oldest other
--     owner). Never to nobody: no heir refuses the delete, as om_last_owner already does.
--   * Keys U made for T's apps that do more than send reports are revoked, and so are U's
--     account keys limited to T's apps, plus any key in T's apps whose maker was never
--     recorded that the person removing U ticked (mushi.also_revoke). A key U made that sends
--     reports and does more is narrowed to report:write instead and handed on (lead,
--     2026-12-07): sending reports gives U nothing a public SDK key doesn't, and the app's
--     reports keep arriving.
--   * Every key still acting as U in T's apps (report-only keys among them) moves to the heir,
--     so an app's bug reports keep arriving.
--   * U's hosted MCP sign-ins on the revoked keys end; U's per-app rows in T are deleted.
--   * One audit row per app in T, sealed by the audit chain trigger.
-- A demotion (owner or admin to member or viewer) does the same for apps and keys, and keeps
-- the per-app rows (team roles win over them in project_access_role).
-- Losing a per-app row (project_members) while not on the app's team does the same for that one
-- app: the app and keys acting as them go to the team's owner, keys they made that do more are
-- revoked. The team trigger's own per-app deletes skip it (mushi.in_team_change).
--
-- Why a key's maker is new: trg_sync_project_api_key_owner sets an app key's owner_user_id to
-- the app's creator, and an app key acts as that owner. So owner_user_id never said who made a
-- key: on production 2026-12-07, 24 of 65 non-SDK app keys were made by someone else. Mint
-- paths now set created_by; older keys get it from their api_key.created audit row where one
-- exists.
--
-- Dry run on production, 2026-12-07 (snapshot, this file, checks, RAISE): active keys 103, of
-- which 57 get a maker (audit actor_type user, console or cli, or an account key's owner); of the
-- 72 doing more than report:write, 46 have a maker and 26 are listed as maker unknown. Every
-- snapshot (keys, apps, team members, per-app rows, MCP sign-ins, audit rows) was equal before
-- and after: this migration revokes, moves and deletes nothing; the triggers act on later
-- deletes and updates. The last owner of every team is still refused.
--
-- Order: apply this before the edge functions that write created_by and call these functions
-- deploy (until then the member routes fall back to the plain write, as today).
--
-- Locks: ADD COLUMN with no default and CREATE TRIGGER take short ACCESS EXCLUSIVE locks on
-- project_api_keys, organization_members and project_members (103, 28 and under 100 rows).
-- lock_timeout 5s.
--
-- Verify:
--   select column_name from information_schema.columns where table_name = 'project_api_keys' and column_name = 'created_by';
--   select tgname from pg_trigger where tgname in ('trg_team_member_removed', 'trg_team_member_demoted', 'trg_project_api_key_created_by');
--   select count(*) from public.project_api_keys where created_by is not null;   -- 57 + account keys
--
-- Rollback (revoked keys stay revoked; a person makes a new key on purpose):
--   drop trigger if exists trg_team_member_removed on public.organization_members;
--   drop trigger if exists trg_team_member_demoted on public.organization_members;
--   drop trigger if exists trg_project_api_key_created_by on public.project_api_keys;
--   drop trigger if exists trg_app_member_removed on public.project_members;
--   drop function if exists public.app_member_removed();
--   drop function if exists public.team_heir(uuid, uuid);
--   drop function if exists public.api_key_made_by(uuid, uuid, uuid);
--   drop function if exists public.team_remove_member(uuid, uuid, uuid, uuid[]);
--   drop function if exists public.team_set_member_role(uuid, uuid, text, uuid, uuid[]);
--   drop function if exists public.team_access_plan(uuid, uuid, text, uuid);
--   drop function if exists public.team_access_change();
--   drop function if exists public.project_api_key_created_by();
--   alter table public.project_api_keys drop column if exists created_by;
-- =============================================================================

SET lock_timeout = '5s';

-- 1. Who made each key ---------------------------------------------------------

ALTER TABLE public.project_api_keys
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.project_api_keys.created_by IS
  'The person who made the key (MB-106). owner_user_id is the app creator for an app key, set by trg_sync_project_api_key_owner, so it does not say who made it. Null: made before 20261212600300 with no api_key.created audit row, or by Mushi itself.';

-- An account key is its owner's own; app-key mint paths pass created_by.
CREATE OR REPLACE FUNCTION public.project_api_key_created_by()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.created_by IS NULL AND NEW.is_org_scoped THEN
    NEW.created_by := NEW.owner_user_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_project_api_key_created_by ON public.project_api_keys;
CREATE TRIGGER trg_project_api_key_created_by BEFORE INSERT ON public.project_api_keys
  FOR EACH ROW EXECUTE FUNCTION public.project_api_key_created_by();

UPDATE public.project_api_keys k
   SET created_by = a.actor_id
  FROM (SELECT DISTINCT ON (resource_id) resource_id, actor_id
          FROM public.audit_logs
         WHERE action = 'api_key.created' AND actor_type IN ('user', 'console', 'cli')
         ORDER BY resource_id, created_at) a
 WHERE a.resource_id = k.id::text
   AND k.created_by IS NULL
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.actor_id);

UPDATE public.project_api_keys
   SET created_by = owner_user_id
 WHERE is_org_scoped AND created_by IS NULL AND owner_user_id IS NOT NULL;

-- 2. What a change takes, for the dialog and for the triggers -----------------

-- Who takes over from p_user in team p_org: the team's owner while they are still one of its
-- owners, else its oldest other owner. Owners only, so never a member who happens to be removing
-- someone. Null when p_user is the last owner.
CREATE OR REPLACE FUNCTION public.team_heir(p_org uuid, p_user uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
    (SELECT o.owner_id FROM organizations o
      WHERE o.id = p_org AND o.owner_id IS DISTINCT FROM p_user
        AND EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id = o.id AND m.user_id = o.owner_id AND m.role = 'owner')),
    (SELECT m.user_id FROM organization_members m
      WHERE m.organization_id = p_org AND m.role = 'owner' AND m.user_id <> p_user
      ORDER BY m.created_at, m.user_id LIMIT 1));
$$;

-- Whether p_user made this key: created_by, or, where created_by was never set (a key made before
-- the mint paths set it), an editor sign-in they approved on it.
CREATE OR REPLACE FUNCTION public.api_key_made_by(p_key uuid, p_created_by uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_created_by = p_user
      OR (p_created_by IS NULL
          AND (EXISTS (SELECT 1 FROM mcp_oauth_refresh_tokens t WHERE t.api_key_id = p_key AND t.user_id = p_user)
            OR EXISTS (SELECT 1 FROM mcp_oauth_requests q WHERE q.api_key_id = p_key AND q.user_id = p_user)));
$$;

-- p_change: 'remove' (leaving the team) or 'demote' (to member or viewer). p_project: only that
-- app of the team (losing a per-app row), else every app of the team.
CREATE OR REPLACE FUNCTION public.team_access_plan(p_org uuid, p_user uuid, p_change text, p_project uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_apps uuid[];
  v_heir uuid := team_heir(p_org, p_user);
BEGIN
  IF p_change NOT IN ('remove', 'demote') THEN
    RAISE EXCEPTION 'team_access_plan: change must be remove or demote' USING errcode = '22023';
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO v_apps FROM projects
   WHERE organization_id = p_org AND (p_project IS NULL OR id = p_project);
  RETURN jsonb_build_object(
    'heir', v_heir,
    'apps_moving', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) ORDER BY p.name), '[]')
                      FROM projects p WHERE p.id = ANY(v_apps) AND p.owner_id = p_user),
    'keys_revoked', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'label', k.label, 'scopes', k.scopes,
                       'last_used', k.last_seen_at, 'app', k.project_id,
                       'also_sends_reports', 'report:write' = ANY(k.scopes)) ORDER BY k.label), '[]')
                       FROM project_api_keys k
                      WHERE k.is_active AND k.scopes <> '{report:write}'
                        AND ((k.project_id = ANY(v_apps) AND NOT ('report:write' = ANY(k.scopes))
                              AND api_key_made_by(k.id, k.created_by, p_user))
                          OR (k.is_org_scoped AND k.owner_user_id = p_user
                              AND k.allowed_project_ids IS NOT NULL AND cardinality(k.allowed_project_ids) > 0
                              AND k.allowed_project_ids <@ v_apps))),
    -- Theirs, sending reports and more: narrowed to report:write and handed on, not revoked.
    'keys_narrowed', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'label', k.label, 'scopes', k.scopes,
                       'last_used', k.last_seen_at, 'app', k.project_id) ORDER BY k.label), '[]')
                       FROM project_api_keys k
                      WHERE k.is_active AND k.scopes <> '{report:write}' AND 'report:write' = ANY(k.scopes)
                        AND k.project_id = ANY(v_apps) AND api_key_made_by(k.id, k.created_by, p_user)),
    'keys_maker_unknown', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'label', k.label, 'scopes', k.scopes,
                       'last_used', k.last_seen_at, 'app', k.project_id,
                       'also_sends_reports', 'report:write' = ANY(k.scopes)) ORDER BY k.label), '[]')
                       FROM project_api_keys k
                      WHERE k.is_active AND k.scopes <> '{report:write}' AND k.project_id = ANY(v_apps)
                        AND k.created_by IS NULL
                        AND NOT EXISTS (SELECT 1 FROM mcp_oauth_refresh_tokens t WHERE t.api_key_id = k.id)
                        AND NOT EXISTS (SELECT 1 FROM mcp_oauth_requests q WHERE q.api_key_id = k.id AND q.user_id IS NOT NULL)),
    'keys_moving', (SELECT count(*) FROM project_api_keys k
                     WHERE k.is_active AND k.project_id = ANY(v_apps) AND k.owner_user_id = p_user),
    'app_rows_deleted', CASE WHEN p_change = 'demote' THEN '[]'::jsonb ELSE
                        (SELECT coalesce(jsonb_agg(jsonb_build_object('app', pm.project_id, 'role', pm.role)), '[]')
                           FROM project_members pm WHERE pm.user_id = p_user AND pm.project_id = ANY(v_apps)) END
  );
END;
$$;

-- 3. The change, inside the delete or the role update -------------------------

CREATE OR REPLACE FUNCTION public.team_access_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_change text := CASE WHEN TG_OP = 'DELETE' THEN 'remove' ELSE 'demote' END;
  v_apps uuid[];
  v_plan jsonb;
  v_heir uuid;
  v_revoked uuid[];
  -- Set by team_remove_member / team_set_member_role; unset for a system delete (account close).
  v_actor uuid := nullif(current_setting('mushi.actor_id', true), '')::uuid;
  v_also uuid[] := coalesce(nullif(current_setting('mushi.also_revoke', true), '')::uuid[], '{}');
BEGIN
  IF TG_OP = 'UPDATE' AND NOT (OLD.role IN ('owner', 'admin') AND NEW.role IN ('member', 'viewer')) THEN
    RETURN NEW;
  END IF;
  -- The team itself is being deleted: nothing to hand over (same rule as om_last_owner).
  IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = OLD.organization_id) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO v_apps FROM projects WHERE organization_id = OLD.organization_id;
  v_plan := team_access_plan(OLD.organization_id, OLD.user_id, v_change);
  v_heir := (v_plan->>'heir')::uuid;
  IF v_heir IS NULL THEN
    RAISE EXCEPTION 'cannot_remove_last_owner' USING errcode = 'P0001';
  END IF;

  UPDATE projects SET owner_id = v_heir WHERE id = ANY(v_apps) AND owner_id = OLD.user_id;
  -- The team's own owner leaves or steps down: the heir holds the team.
  UPDATE organizations SET owner_id = v_heir WHERE id = OLD.organization_id AND owner_id = OLD.user_id;

  WITH r AS (
    UPDATE project_api_keys k SET is_active = false, revoked_at = now()
     WHERE k.is_active
       AND (k.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_revoked') e)
         -- Ticked in the dialog: a key in this team's apps whose maker was never recorded.
         OR (k.id = ANY(v_also) AND k.project_id = ANY(v_apps) AND k.created_by IS NULL))
    RETURNING k.id)
  SELECT coalesce(array_agg(id), '{}') INTO v_revoked FROM r;

  -- Keys of theirs that also send reports keep only that, and go on with the rest below.
  UPDATE project_api_keys SET scopes = '{report:write}'
   WHERE is_active AND id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_narrowed') e);

  UPDATE project_api_keys SET owner_user_id = v_heir
   WHERE is_active AND project_id = ANY(v_apps) AND owner_user_id = OLD.user_id;

  DELETE FROM mcp_oauth_refresh_tokens
   WHERE api_key_id = ANY(v_revoked)
      OR api_key_id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_narrowed') e);

  IF TG_OP = 'DELETE' THEN
    -- Done here for every app at once: the per-app trigger stands aside.
    PERFORM set_config('mushi.in_team_change', '1', true);
    DELETE FROM project_members WHERE user_id = OLD.user_id AND project_id = ANY(v_apps);
    PERFORM set_config('mushi.in_team_change', '', true);
  END IF;

  -- A team with no apps has no app to file an audit row under; the route's own audit row stands.
  INSERT INTO audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata, organization_id)
  SELECT p, coalesce(v_actor, OLD.user_id), CASE WHEN v_actor IS NULL THEN 'system' ELSE 'user' END,
         CASE WHEN TG_OP = 'DELETE' THEN 'team_member.access_removed' ELSE 'team_member.access_lowered' END,
         'organization_member', OLD.user_id::text,
         jsonb_build_object('role', OLD.role, 'new_role', CASE WHEN TG_OP = 'UPDATE' THEN NEW.role END,
                            'heir', v_heir, 'revoked_keys', to_jsonb(v_revoked),
                            'narrowed_keys', v_plan->'keys_narrowed',
                            'apps_moved', v_plan->'apps_moving', 'keys_moved', v_plan->'keys_moving',
                            'app_rows_deleted', v_plan->'app_rows_deleted'),
         OLD.organization_id
    FROM unnest(v_apps) p;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

-- The "om_" guard runs first (alphabetical), so the last owner is refused before anything moves.
DROP TRIGGER IF EXISTS trg_team_member_removed ON public.organization_members;
CREATE TRIGGER trg_team_member_removed BEFORE DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.team_access_change();
DROP TRIGGER IF EXISTS trg_team_member_demoted ON public.organization_members;
CREATE TRIGGER trg_team_member_demoted BEFORE UPDATE OF role ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.team_access_change();

-- 3b. Losing a per-app row while not on that app's team ------------------------
-- No console route removes a per-app member today; this covers SQL deletes and account close.
-- A deleted app (its rows go by cascade after the app row) and someone still on the team (the
-- team role keeps their access) are left alone.
CREATE OR REPLACE FUNCTION public.app_member_removed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org uuid;
  v_plan jsonb;
  v_heir uuid;
  v_revoked uuid[];
  v_actor uuid := nullif(current_setting('mushi.actor_id', true), '')::uuid;
  v_also uuid[] := coalesce(nullif(current_setting('mushi.also_revoke', true), '')::uuid[], '{}');
BEGIN
  IF coalesce(current_setting('mushi.in_team_change', true), '') = '1' THEN
    RETURN OLD;
  END IF;
  SELECT organization_id INTO v_org FROM projects WHERE id = OLD.project_id;
  IF NOT FOUND OR v_org IS NULL THEN
    RETURN OLD;
  END IF;
  IF EXISTS (SELECT 1 FROM organization_members WHERE organization_id = v_org AND user_id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  v_plan := team_access_plan(v_org, OLD.user_id, 'remove', OLD.project_id);
  v_heir := (v_plan->>'heir')::uuid;
  IF v_heir IS NULL THEN
    RAISE EXCEPTION 'cannot_remove_last_owner' USING errcode = 'P0001';
  END IF;

  UPDATE projects SET owner_id = v_heir WHERE id = OLD.project_id AND owner_id = OLD.user_id;

  WITH r AS (
    UPDATE project_api_keys k SET is_active = false, revoked_at = now()
     WHERE k.is_active
       AND (k.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_revoked') e)
         OR (k.id = ANY(v_also) AND k.project_id = OLD.project_id AND k.created_by IS NULL))
    RETURNING k.id)
  SELECT coalesce(array_agg(id), '{}') INTO v_revoked FROM r;

  UPDATE project_api_keys SET scopes = '{report:write}'
   WHERE is_active AND id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_narrowed') e);

  UPDATE project_api_keys SET owner_user_id = v_heir
   WHERE is_active AND project_id = OLD.project_id AND owner_user_id = OLD.user_id;

  DELETE FROM mcp_oauth_refresh_tokens
   WHERE api_key_id = ANY(v_revoked)
      OR api_key_id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_plan->'keys_narrowed') e);

  INSERT INTO audit_logs (project_id, actor_id, actor_type, action, resource_type, resource_id, metadata, organization_id)
  VALUES (OLD.project_id, coalesce(v_actor, OLD.user_id), CASE WHEN v_actor IS NULL THEN 'system' ELSE 'user' END,
          'app_member.access_removed', 'project_member', OLD.user_id::text,
          jsonb_build_object('role', OLD.role, 'heir', v_heir, 'revoked_keys', to_jsonb(v_revoked),
                             'narrowed_keys', v_plan->'keys_narrowed', 'apps_moved', v_plan->'apps_moving', 'keys_moved', v_plan->'keys_moving'),
          v_org);
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_app_member_removed ON public.project_members;
CREATE TRIGGER trg_app_member_removed BEFORE DELETE ON public.project_members
  FOR EACH ROW EXECUTE FUNCTION public.app_member_removed();

-- 4. The routes' entry points: who acts, and the extra keys they ticked -------

CREATE OR REPLACE FUNCTION public.team_remove_member(p_org uuid, p_user uuid, p_actor uuid, p_also_revoke uuid[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan jsonb := team_access_plan(p_org, p_user, 'remove');
  v_found boolean;
BEGIN
  PERFORM set_config('mushi.actor_id', coalesce(p_actor::text, ''), true);
  PERFORM set_config('mushi.also_revoke', coalesce(p_also_revoke, '{}')::text, true);
  DELETE FROM organization_members WHERE organization_id = p_org AND user_id = p_user;
  v_found := FOUND;
  PERFORM set_config('mushi.actor_id', '', true);
  PERFORM set_config('mushi.also_revoke', '', true);
  RETURN v_plan || jsonb_build_object('removed', v_found);
END;
$$;

CREATE OR REPLACE FUNCTION public.team_set_member_role(p_org uuid, p_user uuid, p_role text, p_actor uuid, p_also_revoke uuid[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan jsonb := team_access_plan(p_org, p_user, 'demote');
  v_found boolean;
BEGIN
  PERFORM set_config('mushi.actor_id', coalesce(p_actor::text, ''), true);
  PERFORM set_config('mushi.also_revoke', coalesce(p_also_revoke, '{}')::text, true);
  UPDATE organization_members SET role = p_role WHERE organization_id = p_org AND user_id = p_user;
  v_found := FOUND;
  PERFORM set_config('mushi.actor_id', '', true);
  PERFORM set_config('mushi.also_revoke', '', true);
  RETURN v_plan || jsonb_build_object('changed', v_found);
END;
$$;

REVOKE ALL ON FUNCTION public.team_heir(uuid, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.api_key_made_by(uuid, uuid, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_member_removed() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.team_access_plan(uuid, uuid, text, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.team_access_change() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.team_remove_member(uuid, uuid, uuid, uuid[]) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.team_set_member_role(uuid, uuid, text, uuid, uuid[]) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.project_api_key_created_by() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.team_access_plan(uuid, uuid, text, uuid) TO service_role;
-- account-close.ts asks it, so a closing account's published apps and invitations go to the same owner.
GRANT EXECUTE ON FUNCTION public.team_heir(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.team_remove_member(uuid, uuid, uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.team_set_member_role(uuid, uuid, text, uuid, uuid[]) TO service_role;

RESET lock_timeout;
