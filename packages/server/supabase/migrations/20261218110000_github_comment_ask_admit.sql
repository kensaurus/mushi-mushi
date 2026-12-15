-- =============================================================================
-- Migration: 20261218110000_github_comment_ask_admit
-- Purpose:   A "/mushi change" comment is admitted in one transaction: the
--            delivery and the comment are recorded first (both unique), then
--            the ask is created. A redelivery finds that row and either
--            resumes (no ask yet) or no-ops (the ask exists). The five
--            comment-started asks per repository per hour are counted under
--            a lock on the repository, so concurrent deliveries cannot pass it.
--
--   github_comment_asks.admitted_at       when the ask was queued; the hour
--                                         counts this, not when the comment arrived
--   uq_fix_change_requests_comment        one ask per GitHub comment
--   admit_github_comment_ask(...)         the transaction
--
-- DEPLOY ORDER: apply after 20261218100000, then the code. The code calls
-- this function by name.
--
-- ADDITIVE: one nullable column, one partial unique index, one function.
-- Nothing is deleted.
--
-- Verify:
--   select admitted_at from public.github_comment_asks limit 0;
--   select public.admit_github_comment_ask(
--     'delivery', 1, null, 'o/r', 'https://github.com/o/r/pull/1', 'a', 1,
--     '00000000-0000-4000-8000-000000000001', array['00000000-0000-4000-8000-000000000002']::uuid[],
--     'keep it', 'abc', null, null);  -- raises: the fix is not in a project
--
-- Rollback: revert the code first. Then, only if it has to go:
--   drop function if exists public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text);
--   drop index if exists public.uq_fix_change_requests_comment;
--   alter table public.github_comment_asks drop column if exists admitted_at;
-- =============================================================================

set lock_timeout = '5s';

alter table public.github_comment_asks
  add column if not exists admitted_at timestamptz;
comment on column public.github_comment_asks.admitted_at is
  'When this comment was admitted as a queued ask. The five-per-repository-per-hour limit counts these, in the same transaction as the ask.';
comment on column public.fix_change_requests.source is
  'Where the ask came from: console (Ask for changes) or github_comment (a /mushi change comment on the pull request, from a person who may change the repository).';

create index if not exists idx_github_comment_asks_repo_admitted
  on public.github_comment_asks (repo, admitted_at)
  where outcome = 'queued';

-- One ask per GitHub comment. Console asks leave comment_id null, and nulls do not collide.
create unique index if not exists uq_fix_change_requests_comment
  on public.fix_change_requests (comment_id)
  where comment_id is not null;

create or replace function public.admit_github_comment_ask(
  p_delivery_id text,
  p_comment_id bigint,
  p_project_id uuid,
  p_repo text,
  p_pr_url text,
  p_login text,
  p_github_user_id bigint,
  p_fix_id uuid,
  p_report_ids uuid[],
  p_body text,
  p_head_sha text,
  p_key_id uuid,
  p_key_kind text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_repo text := lower(btrim(p_repo));
  v_url text := lower(rtrim(btrim(p_pr_url), '/'));
  v_row public.github_comment_asks%rowtype;
  v_n integer;
  v_ask uuid;
begin
  if v_repo is null or v_repo = '' or p_delivery_id is null or btrim(p_delivery_id) = '' or p_comment_id is null then
    raise exception 'a comment ask needs a repository, a delivery and a comment' using errcode = '22023';
  end if;
  -- One admission at a time per repository, so two comments cannot both pass the count.
  perform pg_advisory_xact_lock(hashtextextended('github-comment-ask:' || v_repo, 0));

  select * into v_row
    from public.github_comment_asks
   where delivery_id = p_delivery_id or comment_id = p_comment_id
   order by ask_id nulls last
   limit 1
   for update;

  if not found then
    insert into public.github_comment_asks
      (delivery_id, comment_id, project_id, repo, pr_url, commenter_login, commenter_id, outcome)
    values
      (p_delivery_id, p_comment_id, p_project_id, v_repo, v_url, p_login, p_github_user_id, 'received')
    returning * into v_row;
  end if;

  if v_row.ask_id is not null or v_row.outcome = 'queued' then
    return jsonb_build_object('status', 'duplicate', 'ask_id', v_row.ask_id);
  end if;
  if v_row.outcome = 'refused' then
    return jsonb_build_object('status', 'duplicate', 'ask_id', null);
  end if;

  select count(*) into v_n
    from public.github_comment_asks
   where repo = v_repo
     and outcome = 'queued'
     and admitted_at >= now() - interval '1 hour';
  if v_n >= 5 then
    update public.github_comment_asks
       set outcome = 'refused',
           reason = 'the hourly limit for this repository is reached',
           updated_at = now()
     where id = v_row.id;
    return jsonb_build_object('status', 'limited');
  end if;

  begin
    v_ask := public.create_fix_change_request(
      p_project_id => p_project_id,
      p_fix_id => p_fix_id,
      p_report_ids => p_report_ids,
      p_pr_url => v_url,
      p_body => p_body,
      p_asked_by => null,
      p_runner => 'cursor_cloud',
      p_head_sha => p_head_sha,
      p_lane_id => null,
      p_key_id => p_key_id,
      p_key_kind => p_key_kind,
      p_source => 'github_comment',
      p_requested_by_login => p_login,
      p_requested_by_github_id => p_github_user_id,
      p_comment_id => p_comment_id
    );
  exception
    when unique_violation then
      select id into v_ask from public.fix_change_requests where comment_id = p_comment_id;
      if v_ask is not null then
        update public.github_comment_asks
           set outcome = 'queued',
               ask_id = v_ask,
               admitted_at = coalesce(admitted_at, now()),
               updated_at = now()
         where id = v_row.id;
        return jsonb_build_object('status', 'duplicate', 'ask_id', v_ask);
      end if;
      update public.github_comment_asks
         set outcome = 'refused',
             reason = 'changes are already being made',
             updated_at = now()
       where id = v_row.id;
      return jsonb_build_object('status', 'busy');
  end;

  update public.github_comment_asks
     set outcome = 'queued',
         ask_id = v_ask,
         admitted_at = now(),
         reason = null,
         updated_at = now()
   where id = v_row.id;
  return jsonb_build_object('status', 'queued', 'ask_id', v_ask);
end;
$fn$;

revoke all on function public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text) to service_role;

reset lock_timeout;
