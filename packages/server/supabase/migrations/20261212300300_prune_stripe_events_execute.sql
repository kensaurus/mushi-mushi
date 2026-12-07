-- 20261212300300_prune_stripe_events_execute
--
-- prune_stripe_processed_events() runs with the caller's rights and deletes
-- rows. Nothing calls it from a browser (no code, no cron); since
-- 20261212300000 a browser call fails anyway, because client roles hold no
-- delete grant. This takes away the execute right too, so the function is
-- reserved for the service role.
--
-- Rollback: grant execute on function public.prune_stripe_processed_events() to anon, authenticated;
revoke execute on function public.prune_stripe_processed_events() from public, anon, authenticated;
grant execute on function public.prune_stripe_processed_events() to service_role;
