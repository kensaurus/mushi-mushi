-- ============================================================================
-- 20261218340000_second_step_for_people_who_have_one.sql: ADR 0093, amended
--
-- user_requires_mfa(uuid) answers the API's question "does this person's
-- session need the second step (aal2)?" (_shared/mfa-policy.ts, asked by
-- jwtAuth for every one-step session). It is true when:
--   * a team of theirs requires two-step sign-in (as before), or
--   * they have a verified second factor themselves.
--
-- A factor that was started and never verified counts for nothing, so nobody is
-- held to a step they cannot take. Someone with no factor and no such team is
-- unchanged.
--
-- Why SECURITY DEFINER now: the service role cannot read auth.mfa_factors. The
-- body names every object with its schema, the search path is empty, it returns
-- one boolean, and only the service role may call it (grants unchanged).
--
-- Apply any time: the same name, argument and result, so the deployed API uses
-- it at once. A worker keeps an answer for 60 seconds at most.
--
-- ROLLBACK: run the create statement of section 2 in
-- 20261202240000_identity_controls.sql, then
--   alter function public.user_requires_mfa(uuid) security invoker;
-- ============================================================================

set lock_timeout = '5s';

create or replace function public.user_requires_mfa(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.organization_members om
      join public.organizations o on o.id = om.organization_id
     where om.user_id = p_user_id
       and o.require_mfa
  ) or exists (
    select 1
      from auth.mfa_factors f
     where f.user_id = p_user_id
       and f.status = 'verified'
  )
$$;

comment on function public.user_requires_mfa(uuid) is
  'ADR 0093: true when the user has a verified second factor, or belongs to a team that requires two-step sign-in. Called by _shared/mfa-policy.ts with the service key.';

revoke all on function public.user_requires_mfa(uuid) from public, anon, authenticated;
grant execute on function public.user_requires_mfa(uuid) to service_role;
