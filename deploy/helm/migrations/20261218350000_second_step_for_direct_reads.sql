-- ============================================================================
-- 20261218350000_second_step_for_direct_reads.sql: ADR 0093, amended
--
-- The API refuses a one-step (aal1) session of a person who needs the second
-- step (user_requires_mfa). This gives the database the same rule, for what a
-- person's token reaches without the API: tables over REST, row changes over
-- Realtime, and the functions signed-in people may call.
--
--   1. user_requires_mfa runs with row_security = off: if its owner could not
--      see the factors it fails, instead of finding none.
--   2. session_second_step_ok(): may THIS session go on? It takes no argument
--      and answers only about the caller. Two-step sessions pass; a one-step
--      one passes when the person needs no second step; anything it cannot tell
--      is no.
--   3. require_second_step(table): puts one RESTRICTIVE policy on a table, for
--      every command, for signed-in people. A restrictive policy can only take
--      away: rows still need a permissive policy to be seen. Every new table
--      calls it (scripts/check-second-step-policy.mjs).
--   4. The five functions that run with their owner's rights for signed-in
--      people ask the same question first.
-- The four migrations after this one (351000 to 354000) put the policy on the
-- existing tables, a quarter each, so no transaction holds many locks.
--
-- Untouched: the service role, anon, API keys and the SDK (none is the role
-- `authenticated`), and people with no second factor and no such team.
--
-- ROLLBACK: drop policy second_step_required on every public table, then
-- restore the five functions from their earlier migrations, then
--   drop function public.require_second_step(regclass);
--   drop function public.session_second_step_ok();
-- Keep the row_security setting, row security on sdk_versions and the
-- match_fix_corpus revoke: production already has the last two.
-- ============================================================================

set lock_timeout = '2s';

alter function public.user_requires_mfa(uuid) set row_security = off;
-- Fails here, and so applies nothing, where the owner cannot read past row security.
select public.user_requires_mfa('00000000-0000-0000-0000-000000000000'::uuid);

create or replace function public.session_second_step_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when auth.uid() is null then false
    when coalesce(auth.jwt() ->> 'aal', '') = 'aal2' then true
    else not coalesce(public.user_requires_mfa(auth.uid()), true)
  end
$$;

comment on function public.session_second_step_ok() is
  'ADR 0093: may the calling session read and write? True for a two-step session, or a person who needs no second step. About the caller only. Used by the second_step_required policies.';

revoke all on function public.session_second_step_ok() from public, anon;
grant execute on function public.session_second_step_ok() to authenticated, service_role;

create or replace function public.require_second_step(p_table regclass)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = p_table) then
    raise exception 'turn on row level security for % first', p_table;
  end if;
  if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = p_table and p.polname = 'second_step_required') then
    return;
  end if;
  execute format(
    'create policy second_step_required on %s as restrictive for all to authenticated '
    'using ((select public.session_second_step_ok())) with check ((select public.session_second_step_ok()))',
    p_table
  );
end;
$$;

comment on function public.require_second_step(regclass) is
  'ADR 0093: put the second_step_required policy on a table. Migrations call it for every new public table.';

revoke all on function public.require_second_step(regclass) from public, anon, authenticated, service_role;

-- Production has row security on here; a fresh install has the read policy (20260509000003) but never switched it on.
alter table public.sdk_versions enable row level security;

-- Production took this from signed-in people outside the migrations; a fresh install still let them
-- run it with its owner's rights. Only the edge functions call it, with the service role.
do $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'match_fix_corpus' loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ── The functions that run with their owner's rights ───────────────────────
CREATE OR REPLACE FUNCTION public.accept_invitation(p_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_email text;
BEGIN
  -- The second step first (ADR 0093). No signed-in person at all is answered below, as before.
  if auth.uid() is not null and not public.session_second_step_ok() then
    raise exception 'second_step_required' using errcode = '42501', hint = 'Finish two-step sign-in first.';
  end if;
  SELECT email INTO v_email
  FROM auth.users
  WHERE id = auth.uid();

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING errcode = 'P0001';
  END IF;

  SELECT *
    INTO v_inv
  FROM public.invitations
  WHERE token = p_token
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation_invalid_or_expired' USING errcode = 'P0001';
  END IF;

  IF lower(v_inv.email::text) <> lower(v_email) THEN
    RAISE EXCEPTION 'invitation_email_mismatch' USING errcode = 'P0001';
  END IF;

  INSERT INTO public.organization_members(
    organization_id, user_id, role, invited_by, joined_via, last_active_at
  )
  VALUES (
    v_inv.organization_id, auth.uid(), v_inv.role, v_inv.invited_by, 'invitation', now()
  )
  ON CONFLICT (organization_id, user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    invited_by = EXCLUDED.invited_by,
    joined_via = COALESCE(public.organization_members.joined_via, EXCLUDED.joined_via),
    last_active_at = now(),
    updated_at = now();

  UPDATE public.invitations
  SET accepted_at = now(), accepted_by = auth.uid()
  WHERE id = v_inv.id;

  RETURN v_inv.organization_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mushi_link_reporter_token(p_reporter_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tester_id uuid;
  v_updated   integer;
begin
  -- The second step first (ADR 0093). No signed-in person at all is answered below, as before.
  if auth.uid() is not null and not public.session_second_step_ok() then
    raise exception 'second_step_required' using errcode = '42501', hint = 'Finish two-step sign-in first.';
  end if;
  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = auth.uid()
  limit 1;

  if v_tester_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester');
  end if;

  begin
    perform public.scoped_rate_limit_claim(auth.uid(), 'tester_link_reporter', 30, interval '1 hour');
  exception when sqlstate 'P0001' then
    if sqlerrm like 'rate_limit_exceeded%' then
      return jsonb_build_object('ok', false, 'error', 'rate_limited');
    end if;
    raise;
  end;

  update public.reports
  set    tester_id = v_tester_id
  where  reporter_token_hash = public.mushi_reporter_key(p_reporter_token_hash)
    and  (tester_id is null or tester_id = v_tester_id);

  get diagnostics v_updated = row_count;

  return jsonb_build_object('ok', true, 'linked', v_updated);
end;
$function$;

CREATE OR REPLACE FUNCTION public.mushi_get_my_cross_app_reports(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tester_id uuid;
  v_rows      jsonb;
begin
  -- The second step first (ADR 0093). No signed-in person at all is answered below, as before.
  if auth.uid() is not null and not public.session_second_step_ok() then
    raise exception 'second_step_required' using errcode = '42501', hint = 'Finish two-step sign-in first.';
  end if;
  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = auth.uid()
  limit 1;

  if v_tester_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester', 'reports', '[]'::jsonb);
  end if;

  select jsonb_agg(row_to_json(q)) into v_rows
  from (
    select
      r.id,
      left(r.id::text, 8) as short_id,
      coalesce(
        nullif(btrim(r.summary), ''),
        nullif(left(btrim(r.description), 80), '')
      ) as title,
      r.category,
      -- An automatic confirmation (an acceptance check or a stopped signal) the reporter has not
      -- confirmed reads `fixed` to them, as the widget inbox does (reporterFacingStatus, ADR 0139).
      case when r.status = 'verified' and r.verified_at is null
                and r.custom_metadata #>> '{resolution,kind}' in ('acceptance', 'signal')
           then 'fixed' else r.status end as status,
      r.created_at,
      r.updated_at,
      p.id   as project_id,
      p.name as app_name,
      p.slug as app_slug
    from public.reports r
    left join public.projects p on p.id = r.project_id
    where r.tester_id = v_tester_id
    order by r.created_at desc
    limit  greatest(least(coalesce(p_limit, 50), 200), 0)
    offset greatest(coalesce(p_offset, 0), 0)
  ) q;

  return jsonb_build_object(
    'ok',      true,
    'reports', coalesce(v_rows, '[]'::jsonb)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.mushi_get_my_reputation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tester_id uuid;
  v_row       jsonb;
BEGIN
  -- The second step first (ADR 0093). No signed-in person at all is answered below, as before.
  if auth.uid() is not null and not public.session_second_step_ok() then
    raise exception 'second_step_required' using errcode = '42501', hint = 'Finish two-step sign-in first.';
  end if;
  SELECT id INTO v_tester_id
  FROM public.mushi_testers
  WHERE auth_user_id = auth.uid()
  LIMIT 1;

  IF v_tester_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_tester');
  END IF;

  -- Use the private view that includes tester_id; map to widget-friendly shape.
  SELECT jsonb_build_object(
    'tester_id',     lb.tester_id,
    'public_handle', lb.public_handle,
    'display_name',  lb.display_name,
    'rank',          lb.rank,
    'total_points',  lb.total_points_lifetime,
    'points_30d',    lb.total_points_30d
  ) INTO v_row
  FROM public.tester_leaderboard_30d lb
  WHERE lb.tester_id = v_tester_id
  LIMIT 1;

  IF v_row IS NULL THEN
    -- Tester exists but has no leaderboard entry yet.
    SELECT jsonb_build_object(
      'tester_id',     mt.id,
      'public_handle', mt.public_handle,
      'display_name',  mt.display_name,
      'rank',          NULL,
      'total_points',  0,
      'points_30d',    0
    ) INTO v_row
    FROM public.mushi_testers mt
    WHERE mt.id = v_tester_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'reputation', v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.audit_reader_can_see(p_project_id uuid, p_organization_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select auth.uid() is not null and (
    coalesce(public.project_access_role(auth.uid(), p_project_id), '') in ('owner', 'admin')
    or exists (
      select 1 from public.organization_members om
       where om.organization_id = p_organization_id
         and om.user_id = auth.uid()
         and om.role in ('owner', 'admin')
    )
  ) and public.session_second_step_ok()
$function$;
