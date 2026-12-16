-- 20261218110000_region_routing_reads
--
-- GET /v1/region/resolve reads public.region_routing with the service role.
-- Drop policy region_routing_public_read. Revoke SELECT from anon and public.
-- Idempotent. The service role grant is left as it is.
--
-- Rollback:
--   create policy region_routing_public_read on public.region_routing
--     for select using (true);
--   grant select on public.region_routing to anon, public;

drop policy if exists region_routing_public_read on public.region_routing;

revoke select on public.region_routing from anon, public;
