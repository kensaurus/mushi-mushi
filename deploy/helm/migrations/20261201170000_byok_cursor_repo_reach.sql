-- Cursor keys: which GitHub repos the key's Cursor account can reach (owner, 2026-12-01).
-- Cursor's key test (/v1/me) passes for an account whose GitHub cannot see the
-- app's repo, and every cloud fix through it then fails. The key test and the
-- daily key probe store Cursor's GET /v0/repositories answer here, at most
-- every 6 hours (Cursor allows about 30 calls an hour):
--   { "checkedAt": "<iso>", "repos": ["owner/name", ...] }    (lower case)
--   { "checkedAt": "<iso>", "error": "rate_limited" | "refused" | "unavailable" }
-- New cloud fixes and spend-down skip a key whose list lacks the fix's repo
-- (_shared/cursor-repo-reach.ts). Repo names only: no secret. byok_keys keeps
-- its existing RLS; this column adds no new access.
alter table public.byok_keys
  add column if not exists repo_reach jsonb;

comment on column public.byok_keys.repo_reach is
  'Cursor keys only: the GitHub repos the key''s Cursor account reaches ({checkedAt, repos[]}) or why Cursor did not list them ({checkedAt, error}). Read by dispatch and spend-down to skip a key that cannot reach a fix''s repo.';
