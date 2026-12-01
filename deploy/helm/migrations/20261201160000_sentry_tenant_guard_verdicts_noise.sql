-- =============================================================================
-- Sentry intake you can trust: tenant guard, agent verdicts in Sentry, noise
-- policy (ADR 0076). Additive only.
--
-- 1. Tenant guard. A Sentry internal integration's webhook receives issues from
--    every Sentry project in the organization. On 2026-12-01 glot.it's webhook
--    URL filed two issues from other apps (THE-WANTING-MIND-31,
--    HELP-HER-TAKE-PHOTO-W) under glot.it, and a fix agent then opened a PR in
--    glot.it's repo for one of them. Ingest now reads the issue's Sentry project
--    and accepts it only when it is one of the project's configured Sentry
--    projects; a sibling Mushi project (same Mushi organization, same Sentry
--    organization) that owns the slug gets it instead; anything else is
--    dropped and counted. `sentry_project_owners` answers "who owns this slug".
--    `report_external_issues.sentry_project_slug` records which Sentry project
--    a link's issue lives in, so every write back to Sentry (resolve, archive,
--    comment, reopen) can refuse an issue that is not the project's own.
--
-- 2. Verdicts. A fix agent's no-PR verdict (not_actionable, needs_human,
--    wrong_repo) now reaches the Sentry issue. Settings: comment on/off,
--    archive not_actionable on/off, an optional Sentry assignee for
--    needs_human. `sentry_verdict_notes` makes each verdict comment happen once
--    per (project, Sentry issue, verdict), whichever attempt reached it.
--
-- 3. Noise. Sentry issues that are not bugs (rage/dead clicks, Poor INP/LCP/CLS
--    web vitals, the project's own title patterns, issues under its event/user
--    threshold) are filed in the Signals lane (ADR 0075 section 7) with
--    `reports.signal_kind`. `reports.lane` now also reads signal_kind. A
--    minimum level and an environment allowlist are optional and off by
--    default, so existing projects keep filing every error. Every filtered,
--    routed or dropped issue is counted per day in `sentry_intake_counts`, which
--    the Sentry card shows.
--
-- Postgres 17 (hosted 17.11, Compose and Helm supabase/postgres 17.6):
-- ALTER COLUMN ... SET EXPRESSION rewrites `reports` once (about 2,300 rows
-- and 12 MB on 2026-12-01). Idempotent: safe to re-run.
-- =============================================================================

-- ── Project settings ─────────────────────────────────────────────────────────

alter table public.project_settings
  add column if not exists sentry_verdict_comments boolean not null default true,
  add column if not exists sentry_archive_not_actionable boolean not null default true,
  add column if not exists sentry_assignee text,
  add column if not exists sentry_signal_web_vitals boolean not null default true,
  add column if not exists sentry_signal_title_patterns text[] not null default '{}',
  add column if not exists sentry_min_level text,
  add column if not exists sentry_min_events integer,
  add column if not exists sentry_min_users integer,
  add column if not exists sentry_environments text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_assignee_check') then
    alter table public.project_settings add constraint project_settings_sentry_assignee_check
      check (sentry_assignee is null or sentry_assignee ~ '^((user|team):[0-9]{1,20}|[A-Za-z0-9._%+@-]{1,254})$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_signal_title_patterns_check') then
    alter table public.project_settings add constraint project_settings_sentry_signal_title_patterns_check
      check (cardinality(sentry_signal_title_patterns) <= 20);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_min_level_check') then
    alter table public.project_settings add constraint project_settings_sentry_min_level_check
      check (sentry_min_level is null or sentry_min_level in ('debug', 'info', 'warning', 'error', 'fatal'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_min_events_check') then
    alter table public.project_settings add constraint project_settings_sentry_min_events_check
      check (sentry_min_events is null or sentry_min_events between 1 and 100000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_min_users_check') then
    alter table public.project_settings add constraint project_settings_sentry_min_users_check
      check (sentry_min_users is null or sentry_min_users between 1 and 100000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'project_settings_sentry_environments_check') then
    alter table public.project_settings add constraint project_settings_sentry_environments_check
      check (cardinality(sentry_environments) <= 20);
  end if;
end $$;

comment on column public.project_settings.sentry_verdict_comments is
  'Comment on the linked Sentry issue when a fix agent ends without a PR (needs_human, not_actionable, wrong_repo). ADR 0076. Default on.';
comment on column public.project_settings.sentry_archive_not_actionable is
  'Archive the linked Sentry issue (until escalating) when a fix agent finds nothing it can tie to code. ADR 0076. Default on.';
comment on column public.project_settings.sentry_assignee is
  'Sentry assignee for an issue a fix agent says needs a person: user:<id>, team:<id>, a username or an email. Null: nobody is assigned.';
comment on column public.project_settings.sentry_signal_web_vitals is
  'File Sentry web-vital issues (Poor INP, LCP, CLS, FCP, TTFB, FID) as signals, not bugs. ADR 0076. Default on.';
comment on column public.project_settings.sentry_signal_title_patterns is
  'Case-insensitive text; a Sentry issue whose title contains one is filed as a signal. Up to 20.';
comment on column public.project_settings.sentry_min_level is
  'Sentry issues below this level are not filed (counted on the Sentry card). Null: every level is filed (the default).';
comment on column public.project_settings.sentry_min_events is
  'A Sentry issue seen fewer times waits in Signals and becomes a bug when a later delivery or poll shows it reached this. Null: no minimum.';
comment on column public.project_settings.sentry_min_users is
  'Same as sentry_min_events, counted in affected users. Null: no minimum.';
comment on column public.project_settings.sentry_environments is
  'Only Sentry issues from these environments are filed. Empty: every environment (the default).';

-- ── Links know their Sentry project ─────────────────────────────────────────

alter table public.report_external_issues
  add column if not exists sentry_project_slug text;

comment on column public.report_external_issues.sentry_project_slug is
  'For system = sentry: the Sentry project the issue lives in, from the payload or the Sentry API. Writes back to Sentry refuse an issue whose project is not one of the Mushi project''s Sentry projects. Null on links filed before 2026-12-01 until first read.';

-- ── Reports: signal kind and the lane ───────────────────────────────────────

alter table public.reports
  add column if not exists signal_kind text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_signal_kind_check') then
    alter table public.reports add constraint reports_signal_kind_check
      check (signal_kind is null or signal_kind in ('behaviour', 'web_vital', 'title_pattern', 'below_threshold'));
  end if;
end $$;

comment on column public.reports.signal_kind is
  'Why a Sentry issue was filed as a signal, not a bug (ADR 0076): behaviour, web_vital, title_pattern, below_threshold. Null for everything else.';

-- Same rule as 20261130200000_report_signals.sql, plus signal_kind. Mirrored
-- by _shared/report-signal.ts reportLane; report-signal.test.ts keeps them in step.
alter table public.reports
  alter column lane set expression as (
    case
      when signal_promoted_at is not null then 'bug'
      when status in ('fixing', 'fixed', 'resolved', 'verified', 'reopened') then 'bug'
      when source = 'code_audit' then 'signal'
      when signal_kind is not null then 'signal'
      when source = 'sentry' and description ~* '^(rage|dead) (click|tap)([^a-z]|$)' then 'signal'
      else 'bug'
    end
  );

-- ── Verdict comments, once per issue ────────────────────────────────────────

create table if not exists public.sentry_verdict_notes (
  project_id uuid not null references public.projects(id) on delete cascade,
  external_id text not null,
  -- 'assign': the needs_human assignment, claimed apart from the comment so a
  -- refused assignment is retried without a second comment.
  verdict text not null check (verdict in ('needs_human', 'not_actionable', 'wrong_repo', 'assign')),
  report_id uuid references public.reports(id) on delete set null,
  fix_attempt_id uuid,
  created_at timestamptz not null default now(),
  primary key (project_id, external_id, verdict)
);

comment on table public.sentry_verdict_notes is
  'One row per (project, Sentry issue, verdict) Mushi commented on, plus verdict = assign for the needs_human assignment. Inserted before the Sentry call (the claim) and deleted when the call fails, so a verdict is said once and a failed one is tried again. ADR 0076.';

alter table public.sentry_verdict_notes enable row level security;
revoke all on table public.sentry_verdict_notes from anon, authenticated;
grant all on table public.sentry_verdict_notes to service_role;

-- ── What intake filtered, per day ───────────────────────────────────────────

create table if not exists public.sentry_intake_counts (
  project_id uuid not null references public.projects(id) on delete cascade,
  day date not null default (now() at time zone 'utc')::date,
  reason text not null check (reason in (
    'other_project_dropped',
    'other_project_routed',
    'signal_behaviour',
    'signal_web_vital',
    'signal_title_pattern',
    'signal_below_threshold',
    'promoted_threshold',
    'below_min_level',
    'environment_filtered',
    'platform_outage'
  )),
  n integer not null default 0,
  primary key (project_id, day, reason)
);

comment on table public.sentry_intake_counts is
  'Sentry issues intake did not file as bugs, per project, day and reason, so nothing disappears silently. The Sentry card shows the last 30 days. ADR 0076.';

alter table public.sentry_intake_counts enable row level security;
revoke all on table public.sentry_intake_counts from anon, authenticated;
grant all on table public.sentry_intake_counts to service_role;

create or replace function public.bump_sentry_intake_count(p_project_id uuid, p_reason text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.sentry_intake_counts (project_id, day, reason, n)
  values (p_project_id, (now() at time zone 'utc')::date, p_reason, 1)
  on conflict (project_id, day, reason) do update set n = public.sentry_intake_counts.n + 1;
$$;

revoke all on function public.bump_sentry_intake_count(uuid, text) from public;
revoke all on function public.bump_sentry_intake_count(uuid, text) from anon, authenticated;
grant execute on function public.bump_sentry_intake_count(uuid, text) to service_role;

-- ── Who owns a Sentry project slug ──────────────────────────────────────────

-- The other Mushi projects in p_project_id's Mushi organization that list
-- p_sentry_project as their Sentry project (primary or extra) in the same
-- Sentry organization (the project's own slug, else the organization default;
-- both unset counts as the same, the operator's environment). Never
-- p_project_id itself. More than one row means the slug is ambiguous: callers
-- drop the issue instead of picking one. Slugs and org slugs compare trimmed
-- and lowercase on both sides: Sentry's are lowercase, settings saved before
-- 2026-12-01 may not be, and the edge code compares lowercase too.
create or replace function public.sentry_project_owners(p_project_id uuid, p_sentry_project text)
returns table (project_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select p.organization_id,
           lower(coalesce(nullif(btrim(ps.sentry_org_slug), ''), nullif(btrim(ois.sentry_org_slug), ''))) as sentry_org
      from public.projects p
      left join public.project_settings ps on ps.project_id = p.id
      left join public.organization_integration_settings ois on ois.organization_id = p.organization_id
     where p.id = p_project_id
  ),
  wanted as (
    select lower(btrim(p_sentry_project)) as slug
  )
  select p.id
    from me
    cross join wanted
    join public.projects p on p.organization_id = me.organization_id
    join public.project_settings ps on ps.project_id = p.id
    left join public.organization_integration_settings ois on ois.organization_id = p.organization_id
   where p.id <> p_project_id
     and nullif(wanted.slug, '') is not null
     and (
       lower(btrim(ps.sentry_project_slug)) = wanted.slug
       or exists (select 1 from unnest(ps.sentry_extra_project_slugs) as extra(s) where lower(btrim(extra.s)) = wanted.slug)
     )
     and lower(coalesce(nullif(btrim(ps.sentry_org_slug), ''), nullif(btrim(ois.sentry_org_slug), ''))) is not distinct from me.sentry_org
$$;

revoke all on function public.sentry_project_owners(uuid, text) from public;
revoke all on function public.sentry_project_owners(uuid, text) from anon, authenticated;
grant execute on function public.sentry_project_owners(uuid, text) to service_role;
