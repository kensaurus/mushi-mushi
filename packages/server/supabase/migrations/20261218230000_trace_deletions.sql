-- =============================================================================
-- Migration: 20261218230000_trace_deletions
-- Purpose:   Finish a deletion when the trace store does not answer. Additive only.
--
--   trace_deletions                  trace ids of model calls whose report or
--                                    person is already deleted, until Langfuse
--                                    has accepted their deletion. Holds no
--                                    content: the trace id, the app's id and a
--                                    one-way reference to the person, so a
--                                    repeated erasure can say what still waits.
--                                    No foreign key to projects on purpose:
--                                    deleting an app must not drop the list.
--   data_subject_requests.erased_at  when the rows and files went. A request
--                                    with erased_at and traces still waiting
--                                    stays in_progress, never completed.
--
--   delete_report_queue_traces(project, report)   one transaction: queue the
--   erase_subject_queue_traces(project, person…)  trace ids, delete the rows.
--   trace_deletions_result(ids, error)            accepted: drop them and
--                                                 complete the requests with
--                                                 nothing left; refused: note it.
--   trace_deletions_due(limit)                    ids to try (retention-sweep,
--                                                 daily); an app on legal hold
--                                                 waits, unless it was erased
--                                                 despite the hold.
--   trace_deletions_pending(requests)             how many still wait, by request.
--   Service role only.
--
-- Rollback (after the functions that call these are rolled back):
--   drop function public.delete_report_queue_traces(uuid, uuid);
--   drop function public.erase_subject_queue_traces(uuid, text, boolean, text);
--   drop function public.trace_deletions_result(text[], text);
--   drop function public.trace_deletions_due(integer);
--   drop function public.trace_deletions_pending(uuid[]);
--   (keep the table while it has rows: it is the only record of those ids)
-- =============================================================================
set lock_timeout = '3s';

create table if not exists public.trace_deletions (
  trace_id text not null,
  subject_ref text not null default '',
  project_id uuid not null,
  despite_hold boolean not null default false,
  queued_at timestamptz not null default now(),
  last_tried_at timestamptz,
  last_error text,
  primary key (trace_id, subject_ref)
);

comment on table public.trace_deletions is
  'Trace ids still to be deleted from Langfuse after their report or person was deleted. Service role only.';

create index if not exists trace_deletions_subject on public.trace_deletions (subject_ref) where subject_ref <> '';

alter table public.trace_deletions enable row level security;
revoke all on public.trace_deletions from anon, authenticated;

alter table public.data_subject_requests add column if not exists erased_at timestamptz;
comment on column public.data_subject_requests.erased_at is
  'When the person''s rows and files were erased. Still in_progress: model-call traces wait to be deleted (trace_deletions).';

create or replace function private.trace_subject_ref(p_project_id uuid, p_external_user_id text)
returns text
language sql
immutable
set search_path to ''
as $$
  select case when coalesce(btrim(p_external_user_id), '') = '' then ''
         else encode(sha256(convert_to(p_project_id::text || ':' || p_external_user_id, 'UTF8')), 'hex') end;
$$;
revoke all on function private.trace_subject_ref(uuid, text) from public, anon, authenticated;

create or replace function public.delete_report_queue_traces(p_project_id uuid, p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ref text;
  v_ids jsonb;
begin
  -- A hold set after the route's own check: the same refusal as erase_subject.
  perform 1 from public.project_retention_policies p where p.project_id = p_project_id for share;
  if private.project_on_legal_hold(p_project_id) then
    raise exception 'LEGAL_HOLD: this app is on legal hold; the report was not deleted' using errcode = 'P0001';
  end if;

  select private.trace_subject_ref(p_project_id, coalesce(r.reporter_user_id, e.external_user_id)) into v_ref
    from public.reports r
    left join public.end_users e on e.id = r.end_user_id
   where r.id = p_report_id and r.project_id = p_project_id;
  if not found then
    return '[]'::jsonb;
  end if;

  with queued as (
    insert into public.trace_deletions (trace_id, subject_ref, project_id)
    select distinct l.langfuse_trace_id, v_ref, p_project_id
      from public.llm_invocations l
     where l.project_id = p_project_id
       and l.report_id = p_report_id
       and coalesce(l.langfuse_trace_id, '') <> ''
    on conflict (trace_id, subject_ref) do update set project_id = excluded.project_id
    returning trace_id
  )
  select coalesce(jsonb_agg(trace_id), '[]'::jsonb) into v_ids from queued;

  -- The voice note first: the report's delete would only null its link.
  delete from public.voice_intake_sessions v where v.project_id = p_project_id and v.report_id = p_report_id;
  delete from public.reports r where r.id = p_report_id and r.project_id = p_project_id;
  return v_ids;
end;
$$;

-- What erase_subject (or erase_subject_despite_hold, with a reason) does, with
-- the trace ids queued in the same transaction. trace_ids lists every trace of
-- this person that still waits, those of an earlier attempt included.
create or replace function public.erase_subject_queue_traces(
  p_project_id uuid,
  p_external_user_id text,
  p_erase_identity boolean,
  p_hold_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
set statement_timeout = '120s'
as $$
declare
  v_ref    text := private.trace_subject_ref(p_project_id, p_external_user_id);
  v_erased jsonb;
begin
  insert into public.trace_deletions as d (trace_id, subject_ref, project_id, despite_hold)
  select t.id, v_ref, p_project_id, p_hold_reason is not null
    from jsonb_array_elements_text(public.erase_subject_extras(p_project_id, p_external_user_id) -> 'langfuse_trace_ids') as t(id)
   where t.id <> ''
  on conflict (trace_id, subject_ref) do update set despite_hold = d.despite_hold or excluded.despite_hold;

  if p_hold_reason is null then
    v_erased := public.erase_subject(p_project_id, p_external_user_id, p_erase_identity);
  else
    v_erased := public.erase_subject_despite_hold(p_project_id, p_external_user_id, p_erase_identity, p_hold_reason);
  end if;

  return jsonb_build_object(
    'erased', v_erased,
    'trace_ids', coalesce((select jsonb_agg(d.trace_id order by d.trace_id) from public.trace_deletions d where d.subject_ref = v_ref and v_ref <> ''), '[]'::jsonb)
  );
end;
$$;

create or replace function public.trace_deletions_result(p_trace_ids text[], p_error text default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if p_error is not null then
    update public.trace_deletions d
       set last_tried_at = now(), last_error = left(p_error, 200)
     where d.trace_id = any(p_trace_ids);
    return;
  end if;
  delete from public.trace_deletions d where d.trace_id = any(p_trace_ids);
  -- Every erased request with nothing left, so one missed by a crash is healed too.
  update public.data_subject_requests r
     set status = 'completed', fulfilled_at = now()
   where r.status = 'in_progress'
     and r.erased_at is not null
     and not exists (
       select 1 from public.trace_deletions d
        where d.subject_ref = private.trace_subject_ref(r.project_id, r.subject_id) and d.subject_ref <> '');
end;
$$;

create or replace function public.trace_deletions_due(p_limit integer default 1000)
returns setof text
language sql
stable
security definer
set search_path to 'public'
as $$
  select d.trace_id
    from public.trace_deletions d
   where d.despite_hold or not private.project_on_legal_hold(d.project_id)
   group by d.trace_id
   order by min(coalesce(d.last_tried_at, d.queued_at)), d.trace_id
   limit least(greatest(p_limit, 0), 1000);
$$;

create or replace function public.trace_deletions_pending(p_request_ids uuid[])
returns table (request_id uuid, pending bigint)
language sql
stable
security definer
set search_path to 'public'
as $$
  select r.id, count(distinct d.trace_id)
    from public.data_subject_requests r
    join public.trace_deletions d
      on d.subject_ref = private.trace_subject_ref(r.project_id, r.subject_id) and d.subject_ref <> ''
   where r.id = any(p_request_ids)
   group by r.id;
$$;

revoke all on function public.delete_report_queue_traces(uuid, uuid) from public, anon, authenticated;
revoke all on function public.erase_subject_queue_traces(uuid, text, boolean, text) from public, anon, authenticated;
revoke all on function public.trace_deletions_result(text[], text) from public, anon, authenticated;
revoke all on function public.trace_deletions_due(integer) from public, anon, authenticated;
revoke all on function public.trace_deletions_pending(uuid[]) from public, anon, authenticated;
grant execute on function public.delete_report_queue_traces(uuid, uuid) to service_role;
grant execute on function public.erase_subject_queue_traces(uuid, text, boolean, text) to service_role;
grant execute on function public.trace_deletions_result(text[], text) to service_role;
grant execute on function public.trace_deletions_due(integer) to service_role;
grant execute on function public.trace_deletions_pending(uuid[]) to service_role;
