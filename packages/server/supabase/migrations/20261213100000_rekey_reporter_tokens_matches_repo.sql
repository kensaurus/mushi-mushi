-- MB-119: hosted runs the 2026-09-22 body of mushi.rekey_reporter_tokens(). Migration
-- 20260922000019 was edited in place on 2026-11-19 (#1168): its five trigger disable/enable
-- pairs became "only if the trigger exists" guards, for self-hosted installs that lack a trigger.
-- An applied version never runs again, so hosted kept the unguarded body and the repo stopped
-- saying what runs. This re-creates the function from the guarded body the repo holds.
--
-- Hosted behaviour is unchanged: all five triggers exist there. The function is only defined here,
-- not run (it rewrites reporter keys; nothing calls it on a schedule).
-- Check: scripts/check-migration-edits.mjs fails when an applied migration is edited again.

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

  update public.experiment_assignments t set reporter_token = public.mushi_reporter_key(t.reporter_token)
   where t.reporter_token ~ '^[0-9a-f]{64}$'
     and not exists (select 1 from public.experiment_assignments x
                      where x.experiment_id = t.experiment_id
                        and x.reporter_token = public.mushi_reporter_key(t.reporter_token));
  get diagnostics n = row_count;
  select count(*) into s from public.experiment_assignments where reporter_token ~ '^[0-9a-f]{64}$';
  table_name := 'experiment_assignments'; converted := n; skipped := s; return next;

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

comment on function mushi.rekey_reporter_tokens() is
  'Idempotent: converts stored reporter-token digests to mushi_reporter_key(). Run after migration 20260922000019 and again once the matching api is deployed.';

revoke all on function mushi.rekey_reporter_tokens() from public, anon, authenticated;
