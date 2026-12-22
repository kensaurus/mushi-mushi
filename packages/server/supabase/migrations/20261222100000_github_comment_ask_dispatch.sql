-- =============================================================================
-- Migration: 20261222100000_github_comment_ask_dispatch
-- Purpose:   A comment-started ask keeps the Integrations key fingerprint from
--            the fix it continues, and settlement takes the repository lock
--            before the comment row, the same order as admission.
--
--   fix_change_requests.legacy_key_sha256   SHA-256 of the Integrations key
--                                           that paid for the original fix
--   create_fix_change_request(...)          stores that fingerprint
--   admit_github_comment_ask(...)           passes it through
--   settle_github_comment_ask(...)          advisory lock, then the row
--
-- DEPLOY ORDER: apply after 20261220120000, then the code. The code calls the
-- RPCs with the new named argument.
--
-- ADDITIVE: one nullable column, three functions replaced. Nothing is deleted.
--
-- Verify:
--   select legacy_key_sha256 from public.fix_change_requests limit 0;
--   select proname from pg_proc where proname in
--     ('create_fix_change_request', 'admit_github_comment_ask', 'settle_github_comment_ask');
--
-- Rollback: revert the code first. Then, only if it has to go:
--   drop function if exists public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text, text);
--   drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint, text);
--   recreate the previous signatures from 20261220110000 and 20261220100000;
--   recreate settle_github_comment_ask from 20261220120000;
--   alter table public.fix_change_requests drop column if exists legacy_key_sha256;
-- =============================================================================

set lock_timeout = '5s';

alter table public.fix_change_requests
  add column if not exists legacy_key_sha256 text
  check (legacy_key_sha256 is null or legacy_key_sha256 ~ '^[0-9a-f]{64}$');
comment on column public.fix_change_requests.legacy_key_sha256 is
  'SHA-256 of the Integrations Cursor key that paid for the original fix, for a comment-started ask. The key itself is never stored. Dispatch refuses the ask when the current key does not match.';

drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint);
drop function if exists public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint, text);

create function public.create_fix_change_request(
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
  p_comment_id bigint default null,
  p_legacy_key_sha256 text default null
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
  v_hash  text := nullif(btrim(coalesce(p_legacy_key_sha256, '')), '');
begin
  select count(distinct x) into v_count from unnest(p_report_ids) x;
  if v_count = 0 then
    raise exception 'an ask needs at least one report' using errcode = '22023';
  end if;
  if p_source not in ('console', 'github_comment') then
    raise exception 'unknown ask source' using errcode = '22023';
  end if;
  if v_hash is not null and v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'a legacy key fingerprint is 64 hex characters' using errcode = '22023';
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
     source, requested_by_login, requested_by_github_id, comment_id, legacy_key_sha256)
  values
    (p_project_id, p_fix_id, p_fix_id, p_report_ids[1], v_count, v_url, p_body, p_asked_by, p_runner, p_lane_id, p_head_sha, p_key_id, p_key_kind,
     p_source, p_requested_by_login, p_requested_by_github_id, p_comment_id, v_hash)
  returning id into v_id;
  insert into public.fix_change_request_reports (request_id, report_id)
  select distinct v_id, x from unnest(p_report_ids) x;
  return v_id;
end;
$fn$;
revoke all on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.create_fix_change_request(uuid, uuid, uuid[], text, text, uuid, text, text, uuid, uuid, text, text, text, bigint, bigint, text) to service_role;

drop function if exists public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text);
drop function if exists public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text, text);

create function public.admit_github_comment_ask(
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
  p_key_kind text,
  p_legacy_key_sha256 text default null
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
      p_comment_id => p_comment_id,
      p_legacy_key_sha256 => p_legacy_key_sha256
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
revoke all on function public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admit_github_comment_ask(text, bigint, uuid, text, text, text, bigint, uuid, uuid[], text, text, uuid, text, text) to service_role;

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
  v_repo text;
  v_row public.github_comment_asks%rowtype;
begin
  if p_delivery_id is null or btrim(p_delivery_id) = '' then
    raise exception 'a comment settlement needs a delivery' using errcode = '22023';
  end if;
  if p_outcome not in ('queued', 'refused', 'failed') then
    raise exception 'unknown comment outcome' using errcode = '22023';
  end if;

  -- Read the repository without locking the row. Admission takes the
  -- repository lock first, then the row; settlement uses the same order.
  select repo into v_repo
    from public.github_comment_asks
   where delivery_id = p_delivery_id;
  if not found then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('github-comment-ask:' || v_repo, 0));

  select * into v_row
    from public.github_comment_asks
   where delivery_id = p_delivery_id
   for update;
  if not found then
    return;
  end if;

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
