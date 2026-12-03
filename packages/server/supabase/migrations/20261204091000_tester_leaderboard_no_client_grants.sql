-- ============================================================================
-- 20261204091000_tester_leaderboard_no_client_grants
--
-- tester_leaderboard_30d is a materialized view. Materialized views have no
-- row level security, so a client SELECT (even column grants that leave out
-- tester_id) is the view_bypasses_rls finding.
--
-- The public leaderboard is already served by the API with service_role
-- (GET /v1/public/tester-leaderboard, GET /v1/public/marketplace/leaderboard).
-- A tester's own rank is mushi_get_my_reputation (SECURITY DEFINER).
-- tester_leaderboard_30d_public stays for those service-role reads. It is
-- security_invoker, so it needed the matview column grants this revokes;
-- client SELECT on the wrapper is revoked too so it does not error for anon.
--
-- service_role is untouched.
-- ============================================================================

REVOKE ALL ON public.tester_leaderboard_30d FROM anon, authenticated;
REVOKE ALL ON public.tester_leaderboard_30d_public FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
