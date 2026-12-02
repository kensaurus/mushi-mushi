-- ============================================================================
-- 20261202300000_subject_rights_and_log_retention
--
-- Data-subject rights and log retention (DPA review G-07, G-12, G-13).
--
-- 1. export_subject(project, external user id): everything this project holds
--    about one end user, scoped exactly like erase_subject (erase_subject_scope):
--    their reports, comments on them, follows, notification preferences,
--    sessions, support tickets, assistant messages and voice-inbox sessions
--    linked to their reports. Screenshot paths are returned so the API can
--    sign short-lived URLs. Service role only.
-- 2. erase_subject_extras(project, external user id): what lives outside
--    Postgres and must go before the rows do: voice audio object paths,
--    session-replay object paths (reports.custom_metadata.replayPath) and
--    Langfuse trace ids of model calls about the subject's reports. Service
--    role only.
-- 3. erase_subject also deletes the voice-inbox sessions linked to the
--    subject's reports (voice_intake_sessions.report_id is ON DELETE SET NULL,
--    so they used to survive with their transcript). It runs before the
--    reports delete, which would cut the link. Body otherwise unchanged from
--    20261009170000; CREATE OR REPLACE keeps its grants.
-- 4. An index for the fix_events retention window (retention-sweep).
-- 5. mushi_apply_retention (03:30 SQL cron) no longer deletes reports that
--    still have a stored screenshot or session replay: the edge sweep deletes
--    those objects first.
--
-- Every function here is SECURITY DEFINER with an explicit search_path and is
-- revoked from public, anon and authenticated: this database's default ACL
-- grants EXECUTE on new public functions to anon and authenticated.
-- ============================================================================

-- ── 1. export ───────────────────────────────────────────────────────────────
create or replace function public.export_subject(p_project_id uuid, p_external_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '60s'
as $fn$
declare
  v_eu     uuid;
  v_tokens text[];
  v_ids    uuid[];
  v_out    jsonb;
begin
  if p_project_id is null or coalesce(btrim(p_external_user_id), '') = '' then
    raise exception 'project id and subject are required' using errcode = '22004';
  end if;

  select s.end_user_id, s.token_hashes into v_eu, v_tokens
    from public.erase_subject_scope(p_project_id, p_external_user_id) s;
  v_tokens := coalesce(v_tokens, '{}'::text[]);

  select coalesce(array_agg(r.id), '{}'::uuid[]) into v_ids
    from public.reports r
   where r.project_id = p_project_id
     and (r.end_user_id = v_eu
          or r.reporter_user_id = p_external_user_id
          or r.reporter_token_hash = any(v_tokens));

  v_out := jsonb_build_object(
    'subject', p_external_user_id,
    'project_id', p_project_id,
    'generated_at', now(),
    -- Every report column except vectors and internal token digests.
    'reports', coalesce((
      select jsonb_agg(
               (select jsonb_object_agg(e.key, e.value)
                  from jsonb_each(to_jsonb(r)) e
                 where e.key not like '%embedding%'
                   and e.key not in ('reporter_token_hash'))
               order by r.created_at)
        from public.reports r
       where r.id = any(v_ids)), '[]'::jsonb),
    -- Comments on their reports and their own. Staff names are other people's
    -- data, so only the reporter's own author name is included.
    'report_comments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'report_id', c.report_id, 'author_kind', c.author_kind,
               'author_name', case when c.author_kind = 'reporter' then c.author_name end,
               'body', c.body, 'visible_to_reporter', c.visible_to_reporter,
               'created_at', c.created_at, 'edited_at', c.edited_at) order by c.created_at)
        from public.report_comments c
       where c.project_id = p_project_id
         and (c.report_id = any(v_ids)
              or (c.author_kind = 'reporter' and c.reporter_token_hash = any(v_tokens)))), '[]'::jsonb),
    'report_follows', coalesce((
      select jsonb_agg(jsonb_build_object('report_id', f.report_id, 'created_at', f.created_at))
        from public.reporter_report_follows f
       where f.project_id = p_project_id and f.reporter_token_hash = any(v_tokens)), '[]'::jsonb),
    'notification_prefs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'channels', p.channels, 'notification_email', p.notification_email,
               'email_verified_at', p.email_verified_at, 'unsubscribed_at', p.unsubscribed_at,
               'created_at', p.created_at, 'updated_at', p.updated_at))
        from public.reporter_notification_prefs p
       where p.project_id = p_project_id
         and (p.end_user_id = v_eu or p.reporter_token_hash = any(v_tokens))), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'session_id', s.session_id, 'user_agent', s.user_agent, 'entry_route', s.entry_route,
               'page_view_count', s.page_view_count, 'started_at', s.started_at,
               'last_seen_at', s.last_seen_at, 'ended_at', s.ended_at) order by s.started_at)
        from public.end_user_sessions s
       where s.project_id = p_project_id
         and (s.end_user_id = v_eu or s.reporter_token_hash = any(v_tokens))), '[]'::jsonb),
    'support_tickets', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'subject', t.subject, 'body', t.body, 'category', t.category,
               'status', t.status, 'admin_response', t.admin_response,
               'created_at', t.created_at, 'resolved_at', t.resolved_at) order by t.created_at)
        from public.support_tickets t
       where t.project_id = p_project_id and t.reporter_token_hash = any(v_tokens)), '[]'::jsonb),
    'assistant_messages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'thread_id', m.thread_id, 'role', m.role, 'content', m.content,
               'route', m.route, 'created_at', m.created_at) order by m.created_at)
        from public.sdk_assistant_messages m
       where m.project_id = p_project_id
         and (m.end_user_id = v_eu or m.reporter_token_hash = any(v_tokens))), '[]'::jsonb),
    'voice_sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'report_id', v.report_id, 'source', v.source, 'status', v.status,
               'transcript', v.transcript, 'summary', v.summary, 'language', v.language,
               'created_at', v.created_at) order by v.created_at)
        from public.voice_intake_sessions v
       where v.project_id = p_project_id and v.report_id = any(v_ids)), '[]'::jsonb),
    'screenshot_paths', coalesce((
      select jsonb_agg(jsonb_build_object('report_id', r.id, 'path', r.screenshot_path))
        from public.reports r
       where r.id = any(v_ids) and r.screenshot_path is not null), '[]'::jsonb),
    -- Org-level identity, points and activity (the existing export).
    'identity', case when v_eu is not null then public.export_end_user_data(v_eu) end,
    'subject_known', v_eu is not null or cardinality(v_ids) > 0
  );
  return v_out;
end;
$fn$;

-- ── 2. what must go before the rows ─────────────────────────────────────────
create or replace function public.erase_subject_extras(p_project_id uuid, p_external_user_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $fn$
  with s as (select * from public.erase_subject_scope(p_project_id, p_external_user_id)),
  ids as (
    select r.id
      from public.reports r, s
     where r.project_id = p_project_id
       and (r.end_user_id = s.end_user_id
            or r.reporter_user_id = p_external_user_id
            or r.reporter_token_hash = any(s.token_hashes))
  )
  select jsonb_build_object(
    'voice_audio_paths', coalesce((
      select jsonb_agg(distinct p.path) from (
        select v.audio_path as path
          from public.voice_intake_sessions v
         where v.project_id = p_project_id
           and v.report_id in (select id from ids)
           and v.audio_path is not null
        union
        select r.voice_audio_path
          from public.reports r
         where r.id in (select id from ids)
           and r.voice_audio_path is not null) p), '[]'::jsonb),
    'replay_paths', coalesce((
      select jsonb_agg(distinct r.custom_metadata->>'replayPath')
        from public.reports r
       where r.id in (select id from ids)
         and r.custom_metadata->>'replayPath' is not null), '[]'::jsonb),
    'langfuse_trace_ids', coalesce((
      select jsonb_agg(distinct l.langfuse_trace_id)
        from public.llm_invocations l
       where l.project_id = p_project_id
         and l.report_id in (select id from ids)
         and l.langfuse_trace_id is not null), '[]'::jsonb)
  );
$fn$;

-- ── 3. erasure (voice sessions added) ───────────────────────────────────────
create or replace function public.erase_subject(
  p_project_id uuid,
  p_external_user_id text,
  p_erase_identity boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
set statement_timeout = '120s'
as $fn$
declare
  v_eu      uuid;
  v_tokens  text[];
  v_n       integer;
  v_m       integer;
  v_total   integer := 0;
  v_out     jsonb := '{}'::jsonb;
  v_ident   jsonb;
begin
  if p_project_id is null or coalesce(btrim(p_external_user_id), '') = '' then
    raise exception 'project id and subject are required' using errcode = '22004';
  end if;

  select s.end_user_id, s.token_hashes into v_eu, v_tokens
    from public.erase_subject_scope(p_project_id, p_external_user_id) s;
  v_tokens := coalesce(v_tokens, '{}'::text[]);

  -- Before the reports: the reports delete would null report_id and leave
  -- the transcript behind. Audio objects were deleted by the caller first
  -- (erase_subject_extras).
  delete from public.voice_intake_sessions v
   using public.reports r
   where v.project_id = p_project_id
     and v.report_id = r.id
     and r.project_id = p_project_id
     and (r.end_user_id = v_eu
          or r.reporter_user_id = p_external_user_id
          or r.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('voice_sessions', v_n); v_total := v_total + v_n;

  delete from public.reports r
   where r.project_id = p_project_id
     and (r.end_user_id = v_eu
          or r.reporter_user_id = p_external_user_id
          or r.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('reports', v_n); v_total := v_total + v_n;

  delete from public.report_comments c
   where c.project_id = p_project_id and c.author_kind = 'reporter'
     and c.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('report_comments', v_n); v_total := v_total + v_n;

  delete from public.reporter_report_follows f
   where f.project_id = p_project_id and f.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('report_follows', v_n); v_total := v_total + v_n;

  delete from public.reporter_notifications n
   where n.project_id = p_project_id and n.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('reporter_notifications', v_n); v_total := v_total + v_n;

  delete from public.notification_deliveries d
   where d.project_id = p_project_id and d.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('notification_deliveries', v_n); v_total := v_total + v_n;

  delete from public.reporter_notification_prefs p
   where p.project_id = p_project_id
     and (p.end_user_id = v_eu or p.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('notification_prefs', v_n); v_total := v_total + v_n;

  delete from public.reporter_push_subscriptions p
   where p.project_id = p_project_id and p.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('push_subscriptions', v_n); v_total := v_total + v_n;

  delete from public.reporter_reputation p
   where p.project_id = p_project_id and p.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('reputation', v_n); v_total := v_total + v_n;

  delete from public.feature_request_reporter_votes v
   where v.project_id = p_project_id and v.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('feature_votes', v_n); v_total := v_total + v_n;

  delete from public.anti_gaming_events a
   where a.project_id = p_project_id and a.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('anti_gaming_events', v_n); v_total := v_total + v_n;

  delete from public.support_tickets t
   where t.project_id = p_project_id and t.reporter_token_hash = any(v_tokens);
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('support_tickets', v_n); v_total := v_total + v_n;

  -- A device row lists every token digest seen on it. Drop the row when all
  -- of them are the subject's; otherwise remove only the subject's digests.
  delete from public.reporter_devices d
   where d.project_id = p_project_id
     and cardinality(coalesce(d.reporter_tokens, '{}')) > 0
     and d.reporter_tokens <@ v_tokens;
  get diagnostics v_n = row_count;
  update public.reporter_devices d
     set reporter_tokens = array(select t from unnest(d.reporter_tokens) t where t <> all(v_tokens)),
         updated_at = now()
   where d.project_id = p_project_id
     and d.reporter_tokens && v_tokens;
  get diagnostics v_m = row_count;
  v_n := v_n + v_m;
  v_out := v_out || jsonb_build_object('devices', v_n); v_total := v_total + v_n;

  delete from public.sdk_assistant_messages m
   where m.project_id = p_project_id
     and (m.end_user_id = v_eu or m.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('assistant_messages', v_n); v_total := v_total + v_n;

  delete from public.session_page_views pv
   using public.end_user_sessions s
   where s.project_id = p_project_id
     and pv.project_id = s.project_id
     and pv.session_id = s.session_id
     and (s.end_user_id = v_eu or s.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('page_views', v_n); v_total := v_total + v_n;

  delete from public.end_user_sessions s
   where s.project_id = p_project_id
     and (s.end_user_id = v_eu or s.reporter_token_hash = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('sessions', v_n); v_total := v_total + v_n;

  delete from public.product_events e
   where e.project_id = p_project_id
     and (e.end_user_id = v_eu or e.anon_id = any(v_tokens));
  get diagnostics v_n = row_count;
  v_out := v_out || jsonb_build_object('product_events', v_n); v_total := v_total + v_n;

  if v_eu is not null then
    delete from public.end_user_activity a
     where a.project_id = p_project_id and a.end_user_id = v_eu;
    get diagnostics v_n = row_count;
    v_out := v_out || jsonb_build_object('activity', v_n); v_total := v_total + v_n;

    delete from public.experiment_assignments x
     using public.experiments ex
     where x.experiment_id = ex.id and ex.project_id = p_project_id
       and x.end_user_id = v_eu;
    get diagnostics v_n = row_count;
    v_out := v_out || jsonb_build_object('experiment_assignments', v_n); v_total := v_total + v_n;

    delete from public.release_credits rc
     using public.releases rl
     where rc.release_id = rl.id and rl.project_id = p_project_id
       and rc.end_user_id = v_eu;
    get diagnostics v_n = row_count;
    v_out := v_out || jsonb_build_object('release_credits', v_n); v_total := v_total + v_n;
  end if;

  -- Org-level identity: only when the host says the person is gone
  -- everywhere. Another app in the org keeps its link otherwise.
  if p_erase_identity and v_eu is not null then
    v_ident := public.erase_end_user(v_eu);
    v_out := v_out || jsonb_build_object('identity', v_ident);
    v_total := v_total + coalesce((v_ident->>'end_users')::int, 0);
  else
    v_out := v_out || jsonb_build_object('identity', null);
  end if;

  if v_total > 0 then
    insert into public.audit_logs (project_id, actor_id, actor_email, actor_type, action,
                                   resource_type, resource_id, metadata)
    values (p_project_id, '00000000-0000-0000-0000-000000000000', 'erase-subject@mushi-mushi',
            'system', 'compliance.erase_subject', 'end_user', null,
            jsonb_build_object('erased', v_out, 'erase_identity', p_erase_identity));
  end if;

  return v_out || jsonb_build_object('subject_known', v_eu is not null or v_total > 0);
end;
$fn$;

-- ── 4. log retention index ──────────────────────────────────────────────────
create index if not exists fix_events_project_created_idx
  on public.fix_events (project_id, created_at);

-- ── 5. SQL retention leaves screenshot reports to the edge sweep (G-02) ─────
-- Body from 20261202220000_audit_trail_tamper_evident; one condition added.
create or replace function public.mushi_apply_retention()
 returns table(project_id uuid, table_name text, deleted_rows bigint)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  policy record;
  cutoff timestamptz;
  removed bigint;
  m record;
begin
  for policy in
    select prp.*, p.id as pid
    from project_retention_policies prp
    join projects p on p.id = prp.project_id
    where prp.legal_hold = false
  loop
    cutoff := now() - make_interval(days => policy.reports_retention_days);
    -- Only reports without a stored screenshot or replay. The retention-sweep
    -- edge function (03:27) deletes the others object first and keeps a row
    -- whose object could not be deleted; deleting it here would orphan the file.
    delete from reports where reports.project_id = policy.pid and created_at < cutoff
      and reports.screenshot_path is null
      and reports.custom_metadata->>'replayPath' is null;
    get diagnostics removed = row_count;
    project_id := policy.pid; table_name := 'reports'; deleted_rows := removed; return next;

    removed := public.audit_log_prune(
      policy.pid,
      now() - make_interval(days => greatest(policy.audit_retention_days, 365)),
      'retention_policy');
    project_id := policy.pid; table_name := 'audit_logs'; deleted_rows := removed; return next;

    if exists (select 1 from information_schema.tables where information_schema.tables.table_name = 'byok_audit_log') then
      cutoff := now() - make_interval(days => policy.byok_audit_retention_days);
      execute format(
        'DELETE FROM byok_audit_log WHERE project_id = $1 AND ts < $2'
      ) using policy.pid, cutoff;
      get diagnostics removed = row_count;
      project_id := policy.pid; table_name := 'byok_audit_log'; deleted_rows := removed; return next;
    end if;
  end loop;

  for m in select * from public.prune_mcp_tool_invocations_audited() loop
    project_id := m.pruned_project_id; table_name := 'mcp_tool_invocations'; deleted_rows := m.deleted_rows; return next;
  end loop;
end;
$function$;

-- ── grants ──────────────────────────────────────────────────────────────────
revoke all on function public.export_subject(uuid, text) from public, anon, authenticated;
revoke all on function public.erase_subject_extras(uuid, text) from public, anon, authenticated;
revoke all on function public.erase_subject(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.export_subject(uuid, text) to service_role;
grant execute on function public.erase_subject_extras(uuid, text) to service_role;
grant execute on function public.erase_subject(uuid, text, boolean) to service_role;
revoke all on function public.mushi_apply_retention() from public, anon, authenticated;

comment on function public.export_subject(uuid, text) is
  'Service role only (POST /v1/sdk/export-subject, GET /v1/sdk/me/export, console DSAR export). Everything one project holds about one end user, scoped like erase_subject.';
comment on function public.erase_subject_extras(uuid, text) is
  'Service role only. Voice audio paths and Langfuse trace ids for one end user, deleted by the API before erase_subject removes the rows that name them.';
