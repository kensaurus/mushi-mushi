-- 20261224020100_region_routing_reads
--
-- region_routing is read by the server only (functions/_shared/region.ts).
-- Drops policy region_routing_public_read and revokes SELECT from anon,
-- authenticated and public. Policy second_step_required stays. Idempotent.

drop policy if exists region_routing_public_read on public.region_routing;

revoke select on public.region_routing from anon, authenticated, public;
