-- =============================================================================
-- Migration: 20261218280000_match_functions_service_role_only
-- Purpose:   Least privilege for the two vector-search functions. Only the edge functions call them,
--            with the service role (rag.ts, codebase-understand.ts, project-codebase.ts); production's
--            pg_stat_statements showed no call from anon or authenticated. They run with the caller's
--            rights, and anon can't read the tables under them today, so nothing leaked: this takes away
--            what no one uses. Both carried a PUBLIC grant, so anon could still run them through
--            PUBLIC after a revoke from anon alone; PUBLIC goes too.
--
-- Rollback (restores the grants as they were on 2026-12-17):
--   grant execute on function public.match_codebase_files(vector, uuid, integer, text) to public, anon, authenticated;
--   grant execute on function public.match_knowledge_chunks(vector, uuid, integer, uuid) to public, anon, authenticated;
-- =============================================================================
set lock_timeout = '3s';

revoke execute on function public.match_codebase_files(vector, uuid, integer, text) from public, anon, authenticated;
revoke execute on function public.match_knowledge_chunks(vector, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.match_codebase_files(vector, uuid, integer, text) to service_role;
grant execute on function public.match_knowledge_chunks(vector, uuid, integer, uuid) to service_role;

do $$
declare
  fn text;
  r text;
begin
  foreach fn in array array[
    'public.match_codebase_files(vector, uuid, integer, text)',
    'public.match_knowledge_chunks(vector, uuid, integer, uuid)'
  ] loop
    foreach r in array array['anon', 'authenticated'] loop
      if has_function_privilege(r, fn, 'execute') then
        raise exception '% can still execute %', r, fn;
      end if;
    end loop;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'service_role lost execute on %', fn;
    end if;
  end loop;
end $$;
