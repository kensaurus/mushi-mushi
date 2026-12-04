-- =============================================================================
-- The tester leaderboard is read only by the server.
--
-- public.tester_leaderboard_30d is a materialized view: it keeps a copy of its
-- query's rows and has no row level security. Anon and signed-in users could
-- read it through column grants (20260922000011), and its projection
-- tester_leaderboard_30d_public (security_invoker) through it.
--
-- Nothing reads either one as anon or authenticated: the API serves the
-- leaderboard with the service role (GET /v1/public/tester-leaderboard,
-- /v1/public/marketplace/leaderboard) and mushi_get_my_reputation is SECURITY
-- DEFINER. So both leave the client roles, the Data API and GraphQL, and the
-- public leaderboard keeps working through the API.
--
-- REVOKE ... ON a table also revokes the column grants. Idempotent; a no-op
-- where the objects do not exist.
-- =============================================================================

do $$
begin
  if to_regclass('public.tester_leaderboard_30d') is not null then
    revoke all on public.tester_leaderboard_30d from anon, authenticated;
  end if;
  if to_regclass('public.tester_leaderboard_30d_public') is not null then
    revoke all on public.tester_leaderboard_30d_public from anon, authenticated;
  end if;
end
$$;

notify pgrst, 'reload schema';
