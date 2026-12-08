-- MB-118 (MB-013 step C): drop the retired Experiments tables.
--
-- Nothing reads them any more: the console page went in r18, the API (api/routes/experiments.ts)
-- and the experiment-analyzer function too. Hosted holds 4 experiments and 6 variants, all on
-- the owner's own apps, and 0 assignments (exported 2026-12-07 to the status folder). The r18
-- upgrade note told self-hosters that mushi-mushi 1.44.0 drops these tables.
--
-- Two functions still name the tables and would fail once they are gone, so both are re-created
-- here from their bodies in the repo, without the experiment block:
--   public.erase_subject_unchecked  (20261202300000's erase_subject, renamed by 20261212600000;
--                                    the checked public.erase_subject wrapper never names them)
--   mushi.rekey_reporter_tokens     (20261213100000)
-- CREATE OR REPLACE keeps each function's grants and comment.
--
-- Guard: a database with any experiment assignment stops here and changes nothing (real use
-- that must be exported first). The rows are kept in mushi.mb118_experiments_backup for one
-- release, then that table is dropped.
--
-- Rollback (inside one transaction):
--   1. re-run the CREATE TABLE, index, trigger and RLS statements of 20260520220000_experiments.sql,
--      and its policies and grants (the later hardening migrations list them);
--   2. insert into public.experiments select * from jsonb_populate_recordset(null::public.experiments,
--        (select jsonb_agg(row) from mushi.mb118_experiments_backup where source_table = 'experiments'));
--      then the same for public.experiment_variants;
--   3. re-run the function definitions in 20261202300000 (as erase_subject_unchecked) and
--      20261213100000.

begin;
set local lock_timeout = '5s';

-- 1. Refuse real use.
do $guard$
declare
  assigned bigint;
begin
  select count(*) into assigned from public.experiment_assignments;
  if assigned > 0 then
    raise exception 'MB-118: % experiment assignments exist. Export them, then drop the Experiments tables by hand or stay on mushi-mushi 1.43.', assigned;
  end if;
end
$guard$;

-- 2. Keep the rows for one release.
create table if not exists mushi.mb118_experiments_backup (
  source_table text not null check (source_table in ('experiments', 'experiment_variants')),
  row jsonb not null,
  saved_at timestamptz not null default now()
);
revoke all on mushi.mb118_experiments_backup from public, anon, authenticated;
comment on table mushi.mb118_experiments_backup is
  'MB-118: the Experiments rows as they were when the tables were dropped. Drop this table one release later.';

insert into mushi.mb118_experiments_backup (source_table, row)
select 'experiments', to_jsonb(e) from public.experiments e
union all
select 'experiment_variants', to_jsonb(v) from public.experiment_variants v;

-- 3. The two functions, without their experiment block.
create or replace function public.erase_subject_unchecked(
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

create or replace function mushi.rekey_reporter_tokens()
returns table (table_name text, converted bigint, skipped bigint)
language plpgsql
set search_path = ''
as $$
declare
  n bigint;
  s bigint;
begin
  -- Rekeying is not an edit: keep updated_at (and "recently updated" views)
  -- as they were.
  if exists (select 1 from pg_trigger where tgname = 'reports_updated_at' and tgrelid = 'public.reports'::regclass) then alter table public.reports disable trigger reports_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_reporter_devices_updated_at' and tgrelid = 'public.reporter_devices'::regclass) then alter table public.reporter_devices disable trigger trg_reporter_devices_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_reporter_notifications_updated_at' and tgrelid = 'public.reporter_notifications'::regclass) then alter table public.reporter_notifications disable trigger trg_reporter_notifications_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'set_reporter_reputation_updated_at' and tgrelid = 'public.reporter_reputation'::regclass) then alter table public.reporter_reputation disable trigger set_reporter_reputation_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_support_tickets_updated_at' and tgrelid = 'public.support_tickets'::regclass) then alter table public.support_tickets disable trigger trg_support_tickets_updated_at; end if;

  -- Plain columns
  update public.reports set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'reports'; converted := n; skipped := 0; return next;

  update public.end_user_sessions set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'end_user_sessions'; converted := n; skipped := 0; return next;

  update public.anti_gaming_events set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'anti_gaming_events'; converted := n; skipped := 0; return next;

  update public.notification_deliveries set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'notification_deliveries'; converted := n; skipped := 0; return next;

  update public.reporter_notifications set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'reporter_notifications'; converted := n; skipped := 0; return next;

  update public.report_comments set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'report_comments'; converted := n; skipped := 0; return next;

  update public.sdk_assistant_messages set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'sdk_assistant_messages'; converted := n; skipped := 0; return next;

  update public.support_tickets set reporter_token_hash = public.mushi_reporter_key(reporter_token_hash)
   where reporter_token_hash ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'support_tickets'; converted := n; skipped := 0; return next;

  update public.product_events set anon_id = public.mushi_reporter_key(anon_id)
   where anon_id ~ '^[0-9a-f]{64}$';
  get diagnostics n = row_count; table_name := 'product_events.anon_id'; converted := n; skipped := 0; return next;

  -- Unique-keyed columns: never merge two reporters' rows silently.
  update public.reporter_reputation t set reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash)
   where t.reporter_token_hash ~ '^[0-9a-f]{64}$'
     and not exists (select 1 from public.reporter_reputation x
                      where x.project_id = t.project_id
                        and x.reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash));
  get diagnostics n = row_count;
  select count(*) into s from public.reporter_reputation where reporter_token_hash ~ '^[0-9a-f]{64}$';
  table_name := 'reporter_reputation'; converted := n; skipped := s; return next;

  update public.reporter_notification_prefs t set reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash)
   where t.reporter_token_hash ~ '^[0-9a-f]{64}$'
     and not exists (select 1 from public.reporter_notification_prefs x
                      where x.project_id = t.project_id
                        and x.reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash));
  get diagnostics n = row_count;
  select count(*) into s from public.reporter_notification_prefs where reporter_token_hash ~ '^[0-9a-f]{64}$';
  table_name := 'reporter_notification_prefs'; converted := n; skipped := s; return next;

  update public.reporter_push_subscriptions t set reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash)
   where t.reporter_token_hash ~ '^[0-9a-f]{64}$'
     and not exists (select 1 from public.reporter_push_subscriptions x
                      where x.project_id = t.project_id
                        and x.endpoint = t.endpoint
                        and x.reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash));
  get diagnostics n = row_count;
  select count(*) into s from public.reporter_push_subscriptions where reporter_token_hash ~ '^[0-9a-f]{64}$';
  table_name := 'reporter_push_subscriptions'; converted := n; skipped := s; return next;

  update public.feature_request_reporter_votes t set reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash)
   where t.reporter_token_hash ~ '^[0-9a-f]{64}$'
     and not exists (select 1 from public.feature_request_reporter_votes x
                      where x.request_id = t.request_id
                        and x.reporter_token_hash = public.mushi_reporter_key(t.reporter_token_hash));
  get diagnostics n = row_count;
  select count(*) into s from public.feature_request_reporter_votes where reporter_token_hash ~ '^[0-9a-f]{64}$';
  table_name := 'feature_request_reporter_votes'; converted := n; skipped := s; return next;

  -- Anti-fraud device rows keep a list; convert each element, keep first-seen
  -- order, drop a duplicate the conversion creates.
  update public.reporter_devices d
     set reporter_tokens = (
       select array_agg(k order by first_ord)
         from (select case when x ~ '^[0-9a-f]{64}$' then public.mushi_reporter_key(x) else x end as k,
                      min(ord) as first_ord
                 from unnest(d.reporter_tokens) with ordinality as u(x, ord)
                group by 1) keyed)
   where exists (select 1 from unnest(d.reporter_tokens) as x where x ~ '^[0-9a-f]{64}$');
  get diagnostics n = row_count; table_name := 'reporter_devices.reporter_tokens'; converted := n; skipped := 0; return next;

  if exists (select 1 from pg_trigger where tgname = 'reports_updated_at' and tgrelid = 'public.reports'::regclass) then alter table public.reports enable trigger reports_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_reporter_devices_updated_at' and tgrelid = 'public.reporter_devices'::regclass) then alter table public.reporter_devices enable trigger trg_reporter_devices_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_reporter_notifications_updated_at' and tgrelid = 'public.reporter_notifications'::regclass) then alter table public.reporter_notifications enable trigger trg_reporter_notifications_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'set_reporter_reputation_updated_at' and tgrelid = 'public.reporter_reputation'::regclass) then alter table public.reporter_reputation enable trigger set_reporter_reputation_updated_at; end if;
  if exists (select 1 from pg_trigger where tgname = 'trg_support_tickets_updated_at' and tgrelid = 'public.support_tickets'::regclass) then alter table public.support_tickets enable trigger trg_support_tickets_updated_at; end if;
end;
$$;

-- 4. Drop the tables, children first. Their policies, indexes and trigger go with them.
drop table public.experiment_assignments;
drop table public.experiment_variants;
drop table public.experiments;

commit;
