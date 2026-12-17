-- =============================================================================
-- Migration: 20261218210000_report_provenance
-- Purpose:   How a report is known, apart from who filed it (ADR 0143, Proposed).
--            Additive only; existing rows stay null.
--
--   reports.known_by         'lived'     someone ran into it;
--                            'observed'  it was measured, or seen in the running app;
--                            'inferred'  it was worked out from code or settings.
--   reports.evidence_level   for a finding no person ran into:
--                            'suspected'   one model says so;
--                            'verified'    checked against the code by a model of another
--                                          family, or read from the thing itself by a
--                                          fixed check;
--                            'reproduced'  it was seen happening.
--                            Null for a person's own report. A finding with none reads as
--                            suspected.
--   reports.evidence_checks  what the level rests on, as the words do not imply each other:
--                            second_model (read against the code by a model of another family
--                            than the author), fixed_rule (a fixed check read the thing itself),
--                            reproduced (made to happen, or seen happening).
--   reports.author_model, reports.checked_by
--                            the model that wrote the finding, and the model or rule that checked
--                            it. An unknown author cannot be checked by "another" family.
--   reports.risk_kind        'security' or 'data_loss': a harm that may not have reached
--                            anyone yet. Security includes privacy (one person's data shown
--                            to another). Shown as a risk, with no experience breakdown.
--   reports.detector         what found it ('security_check', 'audit:plan-rls-audit'), so
--                            each detector's record can be read.
--
--   reports_reporter_provenance_fill  fills what the writer left empty, from the source, on
--                            insert. The name sorts after reports_reporter_kind_fill:
--                            Postgres runs row triggers in name order, and this one reads
--                            the kind the other one set. An agent account is known only to
--                            the API (a secret lists them), which stores 'agent' itself.
--   attention_counting_since()
--                            when the automatic week began counting (ADR 0142): stamped when this
--                            migration is applied, which is just before the release that starts
--                            counting. The console says "counting since" until seven days passed.
--   report_provenance_backup the old values of every row a backfill of these columns changes
--                            (scripts/backfill-agent-report-provenance.mjs), so it can be put
--                            back exactly. Service role only.
--
-- Rollback:
--   drop table if exists public.report_provenance_backup;
--   drop function if exists public.attention_counting_since();
--   drop trigger if exists reports_reporter_provenance_fill on public.reports;
--   drop function if exists public.reports_reporter_provenance_fill();
--   alter table public.reports drop column if exists known_by, drop column if exists evidence_level,
--     drop column if exists risk_kind, drop column if exists detector;
-- =============================================================================
set lock_timeout = '3s';

alter table public.reports
  add column if not exists known_by text,
  add column if not exists evidence_level text,
  add column if not exists risk_kind text,
  add column if not exists detector text,
  add column if not exists evidence_checks text[],
  add column if not exists author_model text,
  add column if not exists checked_by text;

alter table public.reports drop constraint if exists reports_known_by_check;
alter table public.reports add constraint reports_known_by_check
  check (known_by is null or known_by in ('lived', 'observed', 'inferred')) not valid;
alter table public.reports drop constraint if exists reports_evidence_level_check;
alter table public.reports add constraint reports_evidence_level_check
  check (evidence_level is null or evidence_level in ('suspected', 'verified', 'reproduced')) not valid;
alter table public.reports drop constraint if exists reports_risk_kind_check;
alter table public.reports add constraint reports_risk_kind_check
  check (risk_kind is null or risk_kind in ('security', 'data_loss')) not valid;
alter table public.reports drop constraint if exists reports_detector_check;
alter table public.reports add constraint reports_detector_check
  check (detector is null or detector ~ '^[a-z0-9][a-z0-9:_-]{1,99}$') not valid;
alter table public.reports drop constraint if exists reports_evidence_checks_check;
alter table public.reports add constraint reports_evidence_checks_check
  check (evidence_checks is null or evidence_checks <@ array['second_model', 'fixed_rule', 'reproduced']::text[]) not valid;
alter table public.reports drop constraint if exists reports_evidence_models_check;
alter table public.reports add constraint reports_evidence_models_check
  check (char_length(coalesce(author_model, '')) <= 200 and char_length(coalesce(checked_by, '')) <= 200) not valid;
alter table public.reports validate constraint reports_evidence_checks_check;
alter table public.reports validate constraint reports_evidence_models_check;
alter table public.reports validate constraint reports_known_by_check;
alter table public.reports validate constraint reports_evidence_level_check;
alter table public.reports validate constraint reports_risk_kind_check;
alter table public.reports validate constraint reports_detector_check;

create index if not exists reports_project_risk_kind on public.reports (project_id, risk_kind) where risk_kind is not null;
create index if not exists reports_project_detector on public.reports (project_id, detector, created_at desc) where detector is not null;

comment on column public.reports.known_by is
  'How it is known: lived (someone ran into it), observed (measured, or seen in the running app) or inferred (worked out from code or settings). Filled on insert (reports_reporter_provenance_fill).';
comment on column public.reports.evidence_level is
  'For a finding no person ran into: suspected, verified or reproduced. Null reads as suspected for a finding; a person''s own report has none.';
comment on column public.reports.risk_kind is
  'A harm that may not have reached anyone yet: security (privacy too: one person''s data shown to another) or data_loss. No experience breakdown.';
comment on column public.reports.detector is
  'What found it, for each detector''s record (security_check, audit:<skill>).';

-- The moment this runs, kept as the start of the automatic week.
do $stamp$
begin
  execute format('create or replace function public.attention_counting_since() returns timestamptz '
    'language sql immutable set search_path = '''' as %L', format('select %L::timestamptz', now()::text));
end $stamp$;
revoke all on function public.attention_counting_since() from public, anon, authenticated;
grant execute on function public.attention_counting_since() to service_role;

create table if not exists public.report_provenance_backup (
  batch text not null check (char_length(batch) between 1 and 80),
  report_id uuid not null references public.reports (id) on delete cascade,
  old jsonb not null,
  saved_at timestamptz not null default now(),
  primary key (batch, report_id)
);
create index if not exists report_provenance_backup_report on public.report_provenance_backup (report_id);
alter table public.report_provenance_backup enable row level security;
revoke all on public.report_provenance_backup from anon, authenticated;
comment on table public.report_provenance_backup is
  'Old reporter_kind and provenance values of reports a backfill changed. Service role only.';

create or replace function public.reports_reporter_provenance_fill()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  src text := coalesce(new.source, '');
  kind text := coalesce(new.reporter_kind, '');
  person boolean := kind in ('end_user', 'operator', 'tester');
  -- The SDK caught it in someone's session, with nobody writing it.
  caught boolean := kind = 'machine' and src in ('widget', 'sdk', 'api')
    and (coalesce(new.proactive_trigger, '') in ('window-error', 'unhandled-rejection', 'captureException', 'captureMessage')
         or new.proactive_trigger like 'node-%');
  happened boolean := caught or src in ('sentry', 'cloudwatch');
  -- A fixed check that reads the thing itself, with no model: the live database, the lockfile, the
  -- live site's own rules, the build config. The site watch only when it measured the failure (an
  -- HTTP error or a page that did not load); a page its model judged broken is a model's word.
  fixed_check boolean := src in ('security_check', 'security_advisory', 'site_audit', 'native_config', 'sdk_health')
    or (src = 'site_watch' and coalesce(new.custom_metadata ->> 'problem', '') in ('http_error', 'load_error'));
  -- A model that looked at the running app.
  looked boolean := src in ('fresh_eyes', 'ux_loop', 'ux_scorecard', 'site_watch');
begin
  if new.known_by is null then
    new.known_by := case when person then 'lived' when happened or fixed_check or looked then 'observed' else 'inferred' end;
  end if;
  if new.evidence_level is null and not person then
    new.evidence_checks := coalesce(new.evidence_checks, case when happened then array['reproduced'] when fixed_check then array['fixed_rule'] else array[]::text[] end);
    new.evidence_level := case when 'reproduced' = any (new.evidence_checks) then 'reproduced'
                               when new.evidence_checks && array['second_model', 'fixed_rule'] then 'verified'
                               else 'suspected' end;
    if new.checked_by is null and (happened or fixed_check) then
      new.checked_by := src;
    end if;
  end if;
  if new.risk_kind is null and src in ('security_check', 'security_advisory', 'security_scan', 'ai_scan') then
    new.risk_kind := 'security';
  end if;
  if new.detector is null and not person and src ~ '^[a-z0-9][a-z0-9:_-]{1,99}$' and src not in ('widget', 'sdk', 'api', 'voice') then
    new.detector := src;
  end if;
  return new;
end;
$$;
revoke all on function public.reports_reporter_provenance_fill() from public, anon, authenticated;

drop trigger if exists reports_reporter_provenance_fill on public.reports;
create trigger reports_reporter_provenance_fill
  before insert on public.reports
  for each row execute function public.reports_reporter_provenance_fill();
