-- =============================================================================
-- 20261223100000_device_sign_in_client
--
-- Who started a device sign-in (RFC 8628, /v1/cli/auth/device/*): our CLI, or Lazycow Studio
-- connecting apps to App videos without a pasted code (ADR 0074, third note). A Lazycow
-- sign-in's token only lists projects and makes videos:write keys.
-- ADDITIVE and idempotent: apply BEFORE deploying `api`, which reads the column on every sign-in.
-- Existing rows are the CLI's.
--
-- The table stays service-role only (RLS on, only deny-all and second-step policies, no grants).
--
-- Rollback:
--   alter table public.cli_auth_requests drop column if exists client;
--
-- Verification (after apply):
--   select column_default, is_nullable from information_schema.columns
--    where table_schema = 'public' and table_name = 'cli_auth_requests' and column_name = 'client';
-- =============================================================================
set lock_timeout = '3s';

alter table public.cli_auth_requests
  add column if not exists client text not null default 'cli'
  constraint cli_auth_requests_client_check check (client in ('cli', 'lazycow'));

comment on column public.cli_auth_requests.client is
  'Who started this sign-in: cli, or lazycow (its token only lists projects and makes videos:write keys).';
