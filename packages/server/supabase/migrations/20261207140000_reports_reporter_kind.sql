-- =============================================================================
-- reports.reporter_kind: who wrote a report (end_user | operator | agent | machine)
--
-- `source` says where a report came from, not who wrote it. On 2026-12-05 reports an agent
-- filed through the console API (custom_metadata source 'admin_file', filed_via 'api_key')
-- and agent sweeps sent through the widget counted as people's reports, so "people's reports
-- first" and "person-reported" were not true. Every report now records who wrote it when it
-- is stored.
--
-- One rule set: _shared/reporter-kind.ts reporterKindOf. The function below is its SQL
-- copy, and a BEFORE INSERT trigger fills the column only when the writer left it empty, so
-- none of the ~30 report writers has to change and an edge function deployed before this
-- migration keeps working (nothing in the edge code reads or writes the column yet).
-- reporter-kind-sql.runtime.test.ts checks the TS and SQL answers agree on every rule.
--
-- ADDITIVE: a nullable column, a check, an immutable function, a trigger. NO backfill:
-- existing rows stay NULL, and readers fall back to reporterKindOf on their other columns.
-- A backfill (about 2.6k rows on the hosted project) waits for the lead's OK.
--
-- ROLLBACK:
--   drop trigger if exists reports_reporter_kind_fill on public.reports;
--   drop function if exists public.reports_reporter_kind_fill();
--   drop function if exists public.report_reporter_kind_of(text, text, text, text, text);
--   alter table public.reports drop column if exists reporter_kind;
-- Verify after apply:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'reports' and column_name = 'reporter_kind';  -- 1 row
--   select tgname from pg_trigger where tgname = 'reports_reporter_kind_fill';                   -- 1 row
-- =============================================================================

alter table public.reports
  add column if not exists reporter_kind text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_reporter_kind_check') then
    alter table public.reports
      add constraint reports_reporter_kind_check
      check (reporter_kind is null or reporter_kind in ('end_user', 'operator', 'agent', 'machine'));
  end if;
end $$;

comment on column public.reports.reporter_kind is
  'Who wrote the report: end_user, operator (a team member), agent or machine. Filled on insert '
  'by reports_reporter_kind_fill (rules: _shared/reporter-kind.ts). NULL on rows stored before '
  '2026-12-07; readers fall back to the same rules.';

-- The SQL copy of reporterKindOf (and of reportSourceKindOf, which it reads).
create or replace function public.report_reporter_kind_of(
  p_source text,
  p_metadata_source text,
  p_filed_via text,
  p_platform text,
  p_trigger text
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  src text := coalesce(p_source, '');
  meta text := coalesce(p_metadata_source, '');
  trig text := coalesce(p_trigger, '');
  kind text;
begin
  if meta = 'admin_test_report' then return 'operator'; end if;
  if meta = 'admin_file' then
    return case when p_filed_via = 'console' then 'operator' else 'agent' end;
  end if;
  if meta like 'audit-loop%' or meta like 'console-sweep%' or meta like 'mushi\_drain\_review%' then
    return 'agent';
  end if;

  -- reportSourceKindOf (report-source-kind.ts): a known source, then a check's metadata or
  -- platform, then a backlog import, else a user's report.
  if src = 'sentry' then kind := 'sentry';
  elsif src = 'cloudwatch' then kind := 'alarm';
  elsif src = 'sdk_health' then kind := 'task';
  elsif src in ('site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan',
                'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard',
                'native_config', 'security_check', 'ai_scan') then kind := 'check';
  elsif meta in ('site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan',
                 'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard',
                 'native_config', 'security_check', 'ai_scan')
        or coalesce(p_platform, '') in ('audit', 'code_audit') then kind := 'check';
  elsif p_platform = 'repo' then kind := 'backlog';
  else kind := 'user';
  end if;

  if kind = 'backlog' then return 'agent'; end if;
  if kind = 'check' then
    return case when src in ('fresh_eyes', 'skill_run') then 'agent' else 'machine' end;
  end if;
  if kind <> 'user' then return 'machine'; end if;

  if src = 'linear' then return 'operator'; end if;
  if src not in ('widget', 'sdk', 'api', 'voice', 'store_review') then return 'machine'; end if;
  if meta in ('mushi_sample', 'mushi-marketing-seed') then return 'machine'; end if;
  if trig in ('window-error', 'unhandled-rejection', 'captureException', 'captureMessage')
     or trig like 'node-%' then
    return 'machine';
  end if;
  return 'end_user';
end;
$$;

revoke all on function public.report_reporter_kind_of(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.report_reporter_kind_of(text, text, text, text, text) to service_role;

create or replace function public.reports_reporter_kind_fill()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.reporter_kind is null then
    new.reporter_kind := public.report_reporter_kind_of(
      new.source,
      new.custom_metadata ->> 'source',
      new.custom_metadata ->> 'filed_via',
      new.environment ->> 'platform',
      new.proactive_trigger
    );
  end if;
  return new;
end;
$$;

revoke all on function public.reports_reporter_kind_fill() from public, anon, authenticated;

drop trigger if exists reports_reporter_kind_fill on public.reports;
create trigger reports_reporter_kind_fill
  before insert on public.reports
  for each row execute function public.reports_reporter_kind_fill();
