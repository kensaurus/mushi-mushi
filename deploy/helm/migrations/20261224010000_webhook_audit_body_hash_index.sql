-- ============================================================================
-- webhook_audit_log (webhook_source, body_hash, created_at desc), for the check
-- whether a signed body was already accepted in the last 24 hours
-- (hasAcceptedDuplicate in _shared/webhook-middleware.ts). Without it each
-- lookup reads every row of the source in that window (2026-12-23: 6,759 rows,
-- 11 ms); the GitHub App makes one per delivery, about 6,800 a day.
--
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction, so this file holds
-- nothing else; on prod build it on its own (as 20261213300100 was). Deliveries
-- are written as usual while it builds. A build that stops halfway leaves an
-- invalid index that "if not exists" then skips: drop it and run this again.
--   select indisvalid from pg_index
--    where indexrelid = 'public.webhook_audit_log_body_idx'::regclass;
--
-- Not limited to accepted rows: 99.8% of the rows are accepted, and a filter on
-- outcome would end the cheap in-place update from pending to accepted.
-- Rollback: drop index concurrently if exists public.webhook_audit_log_body_idx;
-- ============================================================================

create index concurrently if not exists webhook_audit_log_body_idx
  on public.webhook_audit_log (webhook_source, body_hash, created_at desc);
