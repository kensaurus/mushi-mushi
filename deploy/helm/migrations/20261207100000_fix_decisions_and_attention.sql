-- =============================================================================
-- Who decided each fix PR, and how much review it got (ADR 0124, phase 0)
--
-- Mushi could not say who closed 161 of 658 unshipped fix PRs in 30 days, and
-- 90% of shipped fixes were folded into batch PRs by agents. Nothing recorded
-- whether a person read a fix PR at all. A trust or attention policy built on
-- that data would learn the fold agents' taste as "the user's trust". This
-- migration only RECORDS; nothing reads it to change behaviour yet.
--
--   fix_decisions          one row per fix attempt: the final decision
--                          (merged, folded, rejected, superseded, closed by
--                          policy), the kind of decider (person, fold_agent,
--                          mushi_policy, external) and how that was known
--                          (actor_evidence). Counted from deploy; nothing is
--                          backfilled.
--   fix_attention_events   raw review signals: GitHub reviews and review
--                          comments, and console views of a fix with a dwell
--                          bucket. Actor kind only, never a login. Kept 90 days.
--   fix_attention_daily    what remains after 90 days: counts per app, day,
--                          source, actor kind and dwell bucket.
--   fix_outcome_baseline   weekly counts for the 2-week baseline. A "person"
--                          decision counts as a person's only with evidence a
--                          person was there: a console session that was not
--                          automated, or a human review on GitHub before it.
--                          A GitHub login alone is not enough: agents on the
--                          owner's machine act with the owner's own token.
--   fix_attempts.expectation / pr_checks.expectation
--                          the expectation contract (phase 1), computed in code
--                          from the diff and Mushi's own checks. Show only.
--
-- Privacy: decided_by_login is cleared after 90 days, and raw attention rows
-- become daily counts after 90 days (fix_attention_rollup, called by the
-- nightly retention-sweep; projects on legal hold are skipped).
--
-- Rollback (nothing else reads these objects):
--   drop view if exists public.fix_outcome_baseline;
--   drop function if exists public.fix_attention_rollup(integer);
--   drop function if exists public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean);
--   drop table if exists public.fix_attention_daily, public.fix_attention_events, public.fix_decisions;
--   alter table public.fix_attempts drop column if exists expectation;
--   alter table public.pr_checks drop column if exists expectation;
-- The edge functions treat a missing function or table as "not recorded" and
-- never fail a merge, a close or a check because of it.
-- =============================================================================

-- ── 1. Decisions ────────────────────────────────────────────────────────────

create table if not exists public.fix_decisions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  fix_attempt_id uuid not null references public.fix_attempts(id) on delete cascade,
  decision text not null
    check (decision in ('merged', 'folded', 'rejected', 'superseded', 'closed_by_policy')),
  decided_by_kind text not null
    check (decided_by_kind in ('person', 'fold_agent', 'mushi_policy', 'external')),
  actor_evidence text not null
    check (actor_evidence in ('console_session', 'console_automation', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none')),
  -- The console user, for decisions made in the console.
  decided_by_user uuid,
  -- The GitHub login that merged or closed it; cleared after 90 days.
  decided_by_login text,
  decided_at timestamptz not null,
  head_sha text,
  pr_number integer,
  -- The expectation contract's time bucket when the decision was made.
  promised_bucket text check (promised_bucket in ('le2', 'le10', 'le30', 'gt30')),
  source text not null
    check (source in ('webhook', 'ci_sync', 'console', 'auto_decide', 'supersede', 'merge_queue', 'release_scan', 'reconcile', 'other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fix_decisions_one_per_attempt unique (fix_attempt_id)
);

create index if not exists fix_decisions_project_decided
  on public.fix_decisions (project_id, decided_at desc);

alter table public.fix_decisions enable row level security;
revoke all on public.fix_decisions from anon, authenticated;

comment on table public.fix_decisions is
  'ADR 0124: the final decision on each fix PR from deploy on, who made it (person, fold_agent, mushi_policy, external) and how that was known. Records only; no policy reads it yet.';
comment on column public.fix_decisions.actor_evidence is
  'console_session (a console user, not automated), console_automation (the console under a driven browser), github_login (a human GitHub account: may be an agent using that account''s token), github_bot, mushi_app, fold_listing (closed into or shipped in a batch PR), none (seen by a sweep that could not tell).';

-- One writer for every path. Merged or folded beats closed (the fix shipped
-- after all); within the same rank, a row nobody could attribute (evidence
-- none) takes the first attribution that arrives. Anything else keeps the
-- row as it is. p_upgrade_only: never insert, only improve an existing row
-- (a path that saw a decision made before deploy must not backfill it).
create or replace function public.record_fix_decision(
  p_fix_attempt_id uuid,
  p_decision text,
  p_kind text,
  p_evidence text,
  p_source text,
  p_decided_at timestamptz,
  p_login text default null,
  p_user uuid default null,
  p_pr_number integer default null,
  p_upgrade_only boolean default false
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_project uuid;
  v_head text;
  v_bucket text;
  v_old record;
  v_rank_new integer := case when p_decision in ('merged', 'folded') then 2 else 1 end;
  v_rank_old integer;
begin
  select a.project_id, a.commit_sha, a.expectation ->> 'bucket'
    into v_project, v_head, v_bucket
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;
  if v_bucket is not null and v_bucket not in ('le2', 'le10', 'le30', 'gt30') then
    v_bucket := null;
  end if;

  select d.decision, d.actor_evidence into v_old
    from public.fix_decisions d
   where d.fix_attempt_id = p_fix_attempt_id
   for update;

  if not found then
    if p_upgrade_only then
      return 'kept';
    end if;
    insert into public.fix_decisions (
      project_id, fix_attempt_id, decision, decided_by_kind, actor_evidence,
      decided_by_user, decided_by_login, decided_at, head_sha, pr_number, promised_bucket, source
    ) values (
      v_project, p_fix_attempt_id, p_decision, p_kind, p_evidence,
      p_user, left(p_login, 100), coalesce(p_decided_at, now()), v_head, p_pr_number, v_bucket, p_source
    )
    on conflict (fix_attempt_id) do nothing;
    if found then
      return 'inserted';
    end if;
    -- A concurrent writer won the insert: compare against its row.
    select d.decision, d.actor_evidence into v_old
      from public.fix_decisions d
     where d.fix_attempt_id = p_fix_attempt_id
     for update;
  end if;

  v_rank_old := case when v_old.decision in ('merged', 'folded') then 2 else 1 end;
  if v_rank_new > v_rank_old
     or (v_rank_new = v_rank_old and v_old.actor_evidence = 'none' and p_evidence <> 'none') then
    update public.fix_decisions
       set decision = p_decision,
           decided_by_kind = p_kind,
           actor_evidence = p_evidence,
           decided_by_user = p_user,
           decided_by_login = left(p_login, 100),
           decided_at = coalesce(p_decided_at, decided_at),
           head_sha = coalesce(v_head, head_sha),
           pr_number = coalesce(p_pr_number, pr_number),
           promised_bucket = coalesce(v_bucket, promised_bucket),
           source = p_source,
           updated_at = now()
     where fix_attempt_id = p_fix_attempt_id;
    return 'upgraded';
  end if;
  return 'kept';
end;
$function$;

revoke all on function public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.record_fix_decision(uuid, text, text, text, text, timestamptz, text, uuid, integer, boolean)
  to service_role;

-- ── 2. Review attention ─────────────────────────────────────────────────────

create table if not exists public.fix_attention_events (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  fix_attempt_id uuid not null references public.fix_attempts(id) on delete cascade,
  source text not null check (source in ('github_review', 'github_review_comment', 'console_view')),
  actor_kind text not null check (actor_kind in ('person', 'bot', 'automation')),
  -- A GitHub review's state (approved, changes_requested, commented, dismissed).
  state text,
  -- How long a console view lasted, as a bucket; never the raw time.
  dwell_bucket text check (dwell_bucket in ('lt10s', 'lt1m', 'lt5m', 'lt15m', 'ge15m')),
  head_sha text,
  at timestamptz not null,
  -- The GitHub review or comment id, or the console view's own id: a retry or
  -- a second delivery of the same signal is one row.
  external_id text not null,
  created_at timestamptz not null default now(),
  constraint fix_attention_events_once unique (fix_attempt_id, source, external_id)
);

create index if not exists fix_attention_events_at on public.fix_attention_events (at);

alter table public.fix_attention_events enable row level security;
revoke all on public.fix_attention_events from anon, authenticated;

comment on table public.fix_attention_events is
  'ADR 0124: raw review signals on fix PRs (GitHub reviews and review comments, console views with a dwell bucket). Actor kind only, no login. Rolled into fix_attention_daily after 90 days.';

create table if not exists public.fix_attention_daily (
  project_id uuid not null references public.projects(id) on delete cascade,
  day date not null,
  source text not null,
  actor_kind text not null,
  dwell_bucket text not null default '',
  events integer not null default 0,
  primary key (project_id, day, source, actor_kind, dwell_bucket)
);

alter table public.fix_attention_daily enable row level security;
revoke all on public.fix_attention_daily from anon, authenticated;

comment on table public.fix_attention_daily is
  'ADR 0124: review signals older than 90 days, as counts per app, UTC day, source, actor kind and dwell bucket.';

-- Raw signals older than p_keep_days become daily counts; GitHub logins on
-- decisions older than that are cleared. Projects on legal hold keep both.
create or replace function public.fix_attention_rollup(p_keep_days integer default 90)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_cut timestamptz := now() - make_interval(days => greatest(coalesce(p_keep_days, 90), 1));
  v_events integer := 0;
  v_logins integer := 0;
begin
  with gone as (
    delete from public.fix_attention_events e
     where e.at < v_cut
       and not exists (
         select 1 from public.project_retention_policies p
          where p.project_id = e.project_id and p.legal_hold
       )
    returning e.project_id, e.at, e.source, e.actor_kind, e.dwell_bucket
  ), agg as (
    select g.project_id,
           (g.at at time zone 'utc')::date as day,
           g.source,
           g.actor_kind,
           coalesce(g.dwell_bucket, '') as dwell_bucket,
           count(*)::integer as n
      from gone g
     group by 1, 2, 3, 4, 5
  ), ins as (
    insert into public.fix_attention_daily as d (project_id, day, source, actor_kind, dwell_bucket, events)
    select project_id, day, source, actor_kind, dwell_bucket, n from agg
    on conflict (project_id, day, source, actor_kind, dwell_bucket)
      do update set events = d.events + excluded.events
    returning 1
  )
  select coalesce(sum(n), 0)::integer into v_events from agg;

  update public.fix_decisions d
     set decided_by_login = null, updated_at = now()
   where d.decided_by_login is not null
     and d.decided_at < v_cut
     and not exists (
       select 1 from public.project_retention_policies p
        where p.project_id = d.project_id and p.legal_hold
     );
  get diagnostics v_logins = row_count;

  return jsonb_build_object('events_rolled_up', v_events, 'logins_cleared', v_logins, 'cutoff', v_cut);
end;
$function$;

revoke all on function public.fix_attention_rollup(integer) from public, anon, authenticated;
grant execute on function public.fix_attention_rollup(integer) to service_role;

-- ── 3. The baseline ─────────────────────────────────────────────────────────

create or replace view public.fix_outcome_baseline
with (security_invoker = true) as
select d.project_id,
       date_trunc('week', d.decided_at)::date as week,
       d.decided_by_kind,
       d.decision,
       d.actor_evidence,
       count(*)::integer as decisions,
       count(*) filter (
         where d.decided_by_kind = 'person'
           and (
             d.actor_evidence = 'console_session'
             or exists (
               select 1 from public.fix_attention_events e
                where e.fix_attempt_id = d.fix_attempt_id
                  and e.source = 'github_review'
                  and e.actor_kind = 'person'
                  and e.at <= d.decided_at
             )
           )
       )::integer as person_counted,
       count(*) filter (where d.promised_bucket is not null)::integer as with_promise
  from public.fix_decisions d
 group by 1, 2, 3, 4, 5;

revoke all on public.fix_outcome_baseline from anon, authenticated;

comment on view public.fix_outcome_baseline is
  'ADR 0124: weekly decision counts for the 2-week baseline. person_counted counts a person''s decision only with evidence a person was there (a non-automated console session, or a human GitHub review before the decision).';

-- ── 4. The expectation contract (phase 1, show only) ─────────────────────────

alter table public.fix_attempts add column if not exists expectation jsonb;
alter table public.pr_checks add column if not exists expectation jsonb;

comment on column public.fix_attempts.expectation is
  'ADR 0124: the expectation contract of the PR''s latest checked head (change type, size, risk, evidence, what was not checked, a review-time bucket). Computed in code; changes no behaviour.';
comment on column public.pr_checks.expectation is
  'ADR 0124: the expectation contract for this head, on agent fix PRs only.';

notify pgrst, 'reload schema';
