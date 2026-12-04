-- ============================================================================
-- 20261204120000_revoke_authenticated_security_definer
--
-- PURPOSE: Close Supabase advisor authenticated_security_definer_function_executable
-- ("Signed-In Users Can Execute SECURITY DEFINER Function").
--
-- OVERVIEW:
-- Default privileges grant EXECUTE on new public functions to anon and
-- authenticated. SECURITY DEFINER runs as the owner and skips RLS, so a
-- signed-in PostgREST caller must not have EXECUTE on those functions.
--
-- The four RPCs that used the caller's JWT (accept_invitation, the three
-- tester community helpers) now take an optional p_user_id. The api edge
-- function verifies the JWT and calls them as the service role. auth.uid()
-- still wins when it is set, so a leftover client grant cannot pick another
-- user.
--
-- Then a catalog sweep revokes EXECUTE from public, anon and authenticated
-- on every public SECURITY DEFINER function. service_role keeps EXECUTE
-- where it already had it (explicit grant or PUBLIC inheritance).
--
-- USAGE: supabase db push / the usual migration step. Idempotent.
-- ============================================================================

-- ── Caller-scoped RPCs: service role passes the JWT user id ─────────────────

drop function if exists public.accept_invitation(text);
create function public.accept_invitation(p_token text, p_user_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $function$
declare
  v_inv public.invitations%rowtype;
  v_email text;
  v_uid uuid := coalesce(auth.uid(), p_user_id);
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = 'P0001';
  end if;

  select email into v_email
  from auth.users
  where id = v_uid;

  if v_email is null then
    raise exception 'unauthenticated' using errcode = 'P0001';
  end if;

  select *
    into v_inv
  from public.invitations
  where token = p_token
    and accepted_at is null
    and revoked_at is null
    and expires_at > now()
  for update;

  if not found then
    raise exception 'invitation_invalid_or_expired' using errcode = 'P0001';
  end if;

  if lower(v_inv.email::text) <> lower(v_email) then
    raise exception 'invitation_email_mismatch' using errcode = 'P0001';
  end if;

  insert into public.organization_members(
    organization_id, user_id, role, invited_by, joined_via, last_active_at
  )
  values (
    v_inv.organization_id, v_uid, v_inv.role, v_inv.invited_by, 'invitation', now()
  )
  on conflict (organization_id, user_id)
  do update set
    role = excluded.role,
    invited_by = excluded.invited_by,
    joined_via = coalesce(public.organization_members.joined_via, excluded.joined_via),
    last_active_at = now(),
    updated_at = now();

  update public.invitations
  set accepted_at = now(), accepted_by = v_uid
  where id = v_inv.id;

  return v_inv.organization_id;
end;
$function$;

comment on function public.accept_invitation(text, uuid) is
  'Accepts an invitation for auth.uid() or, when the service role calls, p_user_id. Locks the invite row, verifies email, and writes organization_members.';

grant execute on function public.accept_invitation(text, uuid) to service_role;
revoke execute on function public.accept_invitation(text, uuid) from public, anon, authenticated;

drop function if exists public.mushi_link_reporter_token(text);
create function public.mushi_link_reporter_token(p_reporter_token_hash text, p_user_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := coalesce(auth.uid(), p_user_id);
  v_tester_id uuid;
  v_updated integer;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester');
  end if;

  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = v_uid
  limit 1;

  if v_tester_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester');
  end if;

  begin
    perform public.scoped_rate_limit_claim(v_uid, 'tester_link_reporter', 30, interval '1 hour');
  exception when sqlstate 'P0001' then
    if sqlerrm like 'rate_limit_exceeded%' then
      return jsonb_build_object('ok', false, 'error', 'rate_limited');
    end if;
    raise;
  end;

  update public.reports
  set tester_id = v_tester_id
  where reporter_token_hash = public.mushi_reporter_key(p_reporter_token_hash)
    and (tester_id is null or tester_id = v_tester_id);

  get diagnostics v_updated = row_count;

  return jsonb_build_object('ok', true, 'linked', v_updated);
end;
$function$;

comment on function public.mushi_link_reporter_token(text, uuid) is
  'Attaches anonymous reporter_token_hash history to the caller''s mushi_testers identity. Service role passes p_user_id after JWT checks.';

grant execute on function public.mushi_link_reporter_token(text, uuid) to service_role;
revoke execute on function public.mushi_link_reporter_token(text, uuid) from public, anon, authenticated;

drop function if exists public.mushi_get_my_cross_app_reports(integer, integer);
create function public.mushi_get_my_cross_app_reports(
  p_limit integer default 50,
  p_offset integer default 0,
  p_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := coalesce(auth.uid(), p_user_id);
  v_tester_id uuid;
  v_rows jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester', 'reports', '[]'::jsonb);
  end if;

  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = v_uid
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
      r.status,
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

comment on function public.mushi_get_my_cross_app_reports(integer, integer, uuid) is
  'Returns reports filed by the caller''s tester identity across projects. Service role passes p_user_id after JWT checks.';

grant execute on function public.mushi_get_my_cross_app_reports(integer, integer, uuid) to service_role;
revoke execute on function public.mushi_get_my_cross_app_reports(integer, integer, uuid) from public, anon, authenticated;

drop function if exists public.mushi_get_my_reputation();
create function public.mushi_get_my_reputation(p_user_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := coalesce(auth.uid(), p_user_id);
  v_tester_id uuid;
  v_row jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester');
  end if;

  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = v_uid
  limit 1;

  if v_tester_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester');
  end if;

  select jsonb_build_object(
    'tester_id',     lb.tester_id,
    'public_handle', lb.public_handle,
    'display_name',  lb.display_name,
    'rank',          lb.rank,
    'total_points',  lb.total_points_lifetime,
    'points_30d',    lb.total_points_30d
  ) into v_row
  from public.tester_leaderboard_30d lb
  where lb.tester_id = v_tester_id
  limit 1;

  if v_row is null then
    select jsonb_build_object(
      'tester_id',     mt.id,
      'public_handle', mt.public_handle,
      'display_name',  mt.display_name,
      'rank',          null,
      'total_points',  0,
      'points_30d',    0
    ) into v_row
    from public.mushi_testers mt
    where mt.id = v_tester_id;
  end if;

  return jsonb_build_object('ok', true, 'reputation', v_row);
end;
$function$;

comment on function public.mushi_get_my_reputation(uuid) is
  'Returns the caller''s global rank and points. Service role passes p_user_id after JWT checks.';

grant execute on function public.mushi_get_my_reputation(uuid) to service_role;
revoke execute on function public.mushi_get_my_reputation(uuid) from public, anon, authenticated;

-- ── Sweep: no signed-in EXECUTE on SECURITY DEFINER ─────────────────────────
do $$
declare
  r record;
  v_svc boolean;
begin
  for r in
    select p.oid, p.oid::regprocedure::text as fn_sig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
       and p.prokind in ('f', 'p')
       and pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
  loop
    v_svc := pg_catalog.has_function_privilege('service_role', r.oid, 'EXECUTE');
    execute format('revoke execute on function %s from public, anon, authenticated', r.fn_sig);
    if v_svc then
      execute format('grant execute on function %s to service_role', r.fn_sig);
    end if;
  end loop;
end
$$;
-- ── End sweep

-- ── Verify: signed-in users cannot execute any public SECURITY DEFINER fn ───
do $$
declare
  leftover text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by 1)
    into leftover
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prokind in ('f', 'p')
     and pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE');
  if leftover is not null then
    raise exception 'authenticated still has EXECUTE on SECURITY DEFINER: %', leftover;
  end if;
end
$$;

notify pgrst, 'reload schema';
notify pgrst, 'reload config';
