-- =============================================================================
-- Migration: 20261220100000_github_comment_asks
-- Purpose:   "/mushi change" on a Mushi fix's open pull request, from GitHub, starts
--            the same ask for changes as the console's Ask for changes. The
--            commenter's permission is checked with the app's installation
--            token before any paid work (least privilege, see
--            _shared/github-comment-ask.ts).
--
--   fix_change_requests.source / requested_by_login / requested_by_github_id /
--     comment_id                         who asked, and from where
--   github_comment_asks                  one row per handled webhook delivery and
--                                        comment: the idempotency lock
--   create_fix_change_request(...)       takes the attribution (defaults keep the
--                                        console's call unchanged)
--
-- DEPLOY ORDER: apply this first, then the code. The code calls the RPC with
-- the new named arguments; the console call (11 named arguments) resolves to
-- this version through the defaults.
--
-- ADDITIVE: four nullable or defaulted columns, one table, one function
-- replaced with the same behaviour plus attribution. Nothing is deleted.
--
-- Verify:
--   select count(*) from public.github_comment_asks;   -- 0 right after apply
--   select has_table_privilege('authenticated', 'public.github_comment_asks', 'select');  -- false
--
-- Rollback: revert the code first. Then, only if it has to go:
--   drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint);
--   (and recreate the 11-argument version from 20261212300400)
--   drop table if exists public.github_comment_asks;
--   alter table public.fix_change_requests drop column if exists source, drop column if exists requested_by_login,
--     drop column if exists requested_by_github_id, drop column if exists comment_id;
-- =============================================================================

set lock_timeout = '5s';

alter table public.fix_change_requests
  add column if not exists source text not null default 'console' check (source in ('console', 'github_comment')),
  add column if not exists requested_by_login text check (requested_by_login is null or char_length(requested_by_login) <= 39),
  add column if not exists requested_by_github_id bigint,
  add column if not exists comment_id bigint;
comment on column public.fix_change_requests.source is
  'Where the ask came from: console (Ask for changes) or github_comment (an @cursor comment on the pull request, from a person who may change the repository).';
comment on column public.fix_change_requests.requested_by_login is
  'The GitHub login of the commenter, for an ask with source github_comment. Never the owner''s or a console user''s name.';

create table if not exists public.github_comment_asks (
  id               uuid primary key default gen_random_uuid(),
  -- The X-GitHub-Delivery id and the comment id: a redelivered webhook or a repeated comment hits one of them.
  delivery_id      text not null unique check (char_length(delivery_id) between 1 and 100),
  comment_id       bigint not null unique,
  project_id       uuid references public.projects(id) on delete cascade,
  -- owner/repo, lower case, as GitHub names it: the cap per repository counts these rows.
  repo             text not null check (char_length(repo) <= 200 and repo = lower(repo)),
  pr_url           text not null check (char_length(pr_url) <= 500 and pr_url = lower(pr_url)),
  commenter_login  text not null check (char_length(commenter_login) <= 39),
  commenter_id     bigint not null,
  outcome          text not null default 'received' check (outcome in ('received', 'queued', 'refused', 'failed')),
  reason           text check (reason is null or char_length(reason) <= 1000),
  ask_id           uuid references public.fix_change_requests(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists idx_github_comment_asks_repo_queued
  on public.github_comment_asks (repo, created_at desc) where outcome = 'queued';
comment on table public.github_comment_asks is
  'One row per GitHub comment that asked Mushi Mushi for changes: the delivery and comment ids are unique (a redelivery is handled once), and the outcome says what happened. Service role only.';

alter table public.github_comment_asks enable row level security;
select public.require_second_step('public.github_comment_asks');
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'github_comment_asks' and policyname = 'github_comment_asks_service') then
    create policy github_comment_asks_service on public.github_comment_asks for all to service_role using (true) with check (true);
  end if;
end $$;
revoke all on table public.github_comment_asks from anon, authenticated;
grant all on table public.github_comment_asks to service_role;

drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text);

create or replace function public.create_fix_change_request(
  p_project_id uuid,
  p_fix_id     uuid,
  p_report_ids uuid[],
  p_pr_url     text,
  p_body       text,
  p_asked_by   uuid,
  p_runner     text,
  p_head_sha   text,
  p_lane_id    uuid default null,
  p_key_id     uuid default null,
  p_key_kind   text default null,
  p_source     text default 'console',
  p_requested_by_login text default null,
  p_requested_by_github_id bigint default null,
  p_comment_id bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_url   text := lower(rtrim(btrim(p_pr_url), '/'));
  v_count integer;
  v_id    uuid;
begin
  select count(distinct x) into v_count from unnest(p_report_ids) x;
  if v_count = 0 then
    raise exception 'an ask needs at least one report' using errcode = '22023';
  end if;
  if p_source not in ('console', 'github_comment') then
    raise exception 'unknown ask source' using errcode = '22023';
  end if;
  if not exists (select 1 from public.fix_attempts f where f.id = p_fix_id and f.project_id = p_project_id)
     or (select count(*) from public.reports r where r.id = any(p_report_ids) and r.project_id = p_project_id) <> v_count then
    raise exception 'the fix or a report is not in this project' using errcode = '23503';
  end if;

  update public.fix_change_requests
     set status = 'needs_person', reason = 'The changes were not finished in time.', finished_at = now(), updated_at = now()
   where pr_url = v_url
     and status in ('queued', 'dispatched', 'running')
     and created_at <= now() - interval '14 hours';

  insert into public.fix_change_requests
    (project_id, fix_attempt_id, fix_id, report_id, report_count, pr_url, body, asked_by, runner, lane_id, head_sha_before, key_id, key_kind,
     source, requested_by_login, requested_by_github_id, comment_id)
  values
    (p_project_id, p_fix_id, p_fix_id, p_report_ids[1], v_count, v_url, p_body, p_asked_by, p_runner, p_lane_id, p_head_sha, p_key_id, p_key_kind,
     p_source, p_requested_by_login, p_requested_by_github_id, p_comment_id)
  returning id into v_id;
  insert into public.fix_change_request_reports (request_id, report_id)
  select distinct v_id, x from unnest(p_report_ids) x;
  return v_id;
end;
$fn$;
revoke all on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint) to service_role;

reset lock_timeout;
