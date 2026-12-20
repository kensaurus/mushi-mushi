-- "Only the owner merges" per app (ADR 0088 amendment, 2026-12-17).
--
-- In an app where it is on, Mushi merges nothing on its own (queue, trains, Decide for me, the verified
-- merge), and a console merge needs an owner's session and their fresh passkey or authenticator check.
-- Off by default, so every app keeps merging as before. Additive; the functions read a missing column as off.
alter table public.project_settings
  add column if not exists owner_merges_only boolean not null default false;

comment on column public.project_settings.owner_merges_only is
  'Only an owner merges fixes in this app, with a fresh passkey or authenticator check. Wins over Decide for me, the merge queue, trains and agent accounts. ADR 0088.';
