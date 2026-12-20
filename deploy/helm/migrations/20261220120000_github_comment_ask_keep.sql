-- =============================================================================
-- Migration: 20261220120000_github_comment_ask_keep
-- Purpose:   A "/mushi change" admission stays counted after the app is
--            deleted, and a failed redelivery cannot clear a queued ask.
--
--   github_comment_asks.project_id     ON DELETE SET NULL: the hourly limit
--                                      counts by repository, so the row stays
--   settle_github_comment_ask(...)     records refused / failed / queued only
--                                      while the row has no ask, under the
--                                      same repository lock as admission
--
-- DEPLOY ORDER: apply after 20261218110000, then the code. The code calls
-- settle_github_comment_ask by name.
--
-- ADDITIVE: one foreign-key action change, one function. Nothing is deleted.
--
-- Verify:
--   select confdeltype from pg_constraint
--     where conname = 'github_comment_asks_project_id_fkey';  -- n (SET NULL)
--   select proname from pg_proc where proname = 'settle_github_comment_ask';
--
-- Rollback: revert the code first. Then, only if it has to go:
--   drop function if exists public.settle_github_comment_ask(text, text, text, uuid);
--   alter table public.github_comment_asks drop constraint if exists github_comment_asks_project_id_fkey;
--   alter table public.github_comment_asks
--     add constraint github_comment_asks_project_id_fkey
--     foreign key (project_id) references public.projects(id) on delete cascade;
-- =============================================================================

set lock_timeout = '5s';

alter table public.github_comment_asks
  drop constraint if exists github_comment_asks_project_id_fkey;
alter table public.github_comment_asks
  add constraint github_comment_asks_project_id_fkey
  foreign key (project_id) references public.projects(id) on delete set null;

create or replace function public.settle_github_comment_ask(
  p_delivery_id text,
  p_outcome text,
  p_reason text,
  p_ask_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_row public.github_comment_asks%rowtype;
begin
  if p_delivery_id is null or btrim(p_delivery_id) = '' then
    raise exception 'a comment settlement needs a delivery' using errcode = '22023';
  end if;
  if p_outcome not in ('queued', 'refused', 'failed') then
    raise exception 'unknown comment outcome' using errcode = '22023';
  end if;

  select * into v_row
    from public.github_comment_asks
   where delivery_id = p_delivery_id
   for update;
  if not found then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('github-comment-ask:' || v_row.repo, 0));

  -- Re-read under the lock: admission may have queued the ask while this waited.
  select * into v_row
    from public.github_comment_asks
   where id = v_row.id
   for update;

  if v_row.ask_id is not null or v_row.outcome = 'queued' then
    return;
  end if;

  update public.github_comment_asks
     set outcome = p_outcome,
         reason = case when p_reason is null or btrim(p_reason) = '' then null else left(p_reason, 1000) end,
         ask_id = case when p_outcome = 'queued' then p_ask_id else ask_id end,
         updated_at = now()
   where id = v_row.id
     and ask_id is null
     and outcome is distinct from 'queued';
end;
$fn$;

revoke all on function public.settle_github_comment_ask(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.settle_github_comment_ask(text, text, text, uuid) to service_role;

reset lock_timeout;
