-- 20261218150000_region_routing_reads
--
-- Drops policy region_routing_public_read and revokes SELECT from anon and public.
-- Idempotent.

drop policy if exists region_routing_public_read on public.region_routing;

revoke select on public.region_routing from anon, public;
