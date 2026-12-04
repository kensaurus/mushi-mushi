-- =============================================================================
-- public.agent_fix_cost_functions() gets a fixed search_path.
--
-- It returns a constant list of edge function names (20261202230000) and names
-- no table, so an empty search_path changes nothing it does. Its one caller is
-- rollup_agent_behaviour, a SECURITY DEFINER function owned by the migration
-- role, so the client roles lose EXECUTE as well.
--
-- Idempotent; a no-op where the function does not exist.
-- =============================================================================

do $$
begin
  if to_regprocedure('public.agent_fix_cost_functions()') is not null then
    alter function public.agent_fix_cost_functions() set search_path = '';
    revoke execute on function public.agent_fix_cost_functions() from public, anon, authenticated;
    grant execute on function public.agent_fix_cost_functions() to service_role;
  end if;
end
$$;
