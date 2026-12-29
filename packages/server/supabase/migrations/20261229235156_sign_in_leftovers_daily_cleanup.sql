-- Supabase Auth leaves a row in auth.flow_state for every sign-in that was
-- started and never removes it. Nothing in the app reads them, and a sign-in is
-- finished within minutes, so two days is ample. Live since 2026-12-30 (this
-- file carries the version the live ledger already holds, so it never runs twice there).
select cron.schedule('mushi-sign-in-leftovers-prune', '53 3 * * *', $$delete from auth.flow_state where created_at < now() - interval '2 days'$$);
