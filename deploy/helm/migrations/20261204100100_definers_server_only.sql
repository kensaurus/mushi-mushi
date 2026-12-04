-- =============================================================================
-- Two SECURITY DEFINER functions are called only by the server.
--
-- get_org_feature_flags(uuid) and get_tester_apps_enriched(uuid) check the
-- caller themselves (the service role, or a member or the tester by
-- auth.uid()), but only the API calls them, with the service role
-- (published-apps.ts, tester-marketplace.ts). Signed-in users never need
-- them, so they lose EXECUTE and the API keeps working. The definers signed-in
-- users do call check auth.uid() themselves, or are used by row level
-- security policies, and keep it.
--
-- Idempotent; a no-op where a function does not exist.
-- =============================================================================

do $$
declare
  f regprocedure;
begin
  foreach f in array array[
    to_regprocedure('public.get_org_feature_flags(uuid)'),
    to_regprocedure('public.get_tester_apps_enriched(uuid)')
  ] loop
    if f is not null then
      execute format('revoke execute on function %s from public, anon, authenticated', f);
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end
$$;

notify pgrst, 'reload schema';
