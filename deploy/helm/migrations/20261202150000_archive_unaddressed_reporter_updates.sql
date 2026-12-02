-- ============================================================================
-- Archive the reporter updates nobody could read (owner, 2026-12-02:
-- "housekeep old stuff").
--
-- 20261202120000 stopped new updates to reporters nobody can reach. The
-- 2,582 rows written before it (3 Oct – 1 Dec 2026, addressed to code-audit,
-- sentry-webhook, admin-filed, cron:* and site checks) were never read
-- (read_at is null on every one). They move to an archive table with the same
-- columns, so the Sent tile and the reporter inbox count only real updates.
-- Nothing references reporter_notifications by foreign key.
--
-- Undo (puts every row back, then empties the archive):
--   insert into public.reporter_notifications select * from public.reporter_notifications_archive;
--   delete from public.reporter_notifications_archive;
-- ============================================================================

create table if not exists public.reporter_notifications_archive
  (like public.reporter_notifications including defaults);

alter table public.reporter_notifications_archive
  add primary key (id);

comment on table public.reporter_notifications_archive is
  'Reporter updates addressed to nobody a reporter could read, moved out on 2026-12-02 (see 20261202150000). Service role only.';

alter table public.reporter_notifications_archive enable row level security;
revoke all on public.reporter_notifications_archive from anon, authenticated;

with moved as (
  delete from public.reporter_notifications n
   where not public.mushi_reporter_is_addressable(n.reporter_token_hash)
     and n.read_at is null
  returning n.*
)
insert into public.reporter_notifications_archive
select * from moved;
