-- =============================================================================
-- Migration: 20261218200000_budget_flow_and_accepted_unread
-- Purpose:   The weekly reading time is compared with the week's new reading, not
--            with the pile that already waits (ADR 0142, Proposed). Additive only.
--
--   owner_attention_budgets.backlog_percent
--                             the share of the week kept for fixes that already
--                             wait, while any do. Default 50.
--   attention_starts          one row per automatic fix the gate let start that is
--                             likely to need a person: what the week is counted
--                             from. 'week' uses the week's time; 'security_extra' is
--                             a checked high or critical security fix started although
--                             the week is full. Service role only.
--   attention_week()          the starts that still count: the last 7 days, without
--                             the ones that ended with no pull request (nothing to
--                             read), each at the least time it takes to read.
--   attention_reserve()       one start, decided and recorded under one lock per
--                             owner, so two callers never both take the last place.
--   attention_waits.rank      how urgent the waiting fix is (attention-rank.ts): the
--                             more urgent one starts first.
--   reports.evidence_level    how sure a machine finding is: 'suspected', 'verified' or
--                             'reproduced'. Empty for now: nothing writes it yet, and an
--                             empty one reads as suspected.
--   fix_hold_decisions        two more outcomes, both a verified person's and neither
--                             a read: 'accepted_unread' (accepted without reading) and
--                             'accepted_sample' (the rest of a list whose sample had no
--                             fault). Code from before this migration reads an outcome
--                             it does not know as "nobody decided".
--   held_ship_marks()         an app's fixes that shipped past a hold and need more than
--                             the 30-day list says: 'aged_out' (shipped before a time, and
--                             no verified person read or accepted it since: the list used to
--                             drop it without a word) and 'reverted' (nothing left to read).
--   held_fix_samples          one acceptance sample of an app's unread low and medium
--                             risk shipped fixes: the list and the random sample are
--                             fixed when it starts. Service role only.
--
-- Rollback:
--   drop function if exists public.attention_reserve(uuid, uuid, uuid[], text, integer, boolean, integer, boolean);
--   drop function if exists public.attention_week(uuid);
--   drop table if exists public.attention_starts;
--   drop table if exists public.held_fix_samples;
--   drop function if exists public.held_ship_marks(uuid, timestamptz);
--   alter table public.attention_waits drop column if exists rank;
--   alter table public.reports drop column if exists evidence_level;
--   alter table public.owner_attention_budgets drop column if exists backlog_percent;
--   (delete the accepted_* rows of fix_hold_decisions, restore its outcome check and
--    record_hold_decision from 20261217120000)
-- =============================================================================
set lock_timeout = '3s';

alter table public.owner_attention_budgets
  add column if not exists backlog_percent smallint not null default 50;
alter table public.owner_attention_budgets drop constraint if exists owner_attention_budgets_backlog_range;
alter table public.owner_attention_budgets
  add constraint owner_attention_budgets_backlog_range check (backlog_percent between 0 and 100);

alter table public.attention_waits add column if not exists rank smallint;

alter table public.reports add column if not exists evidence_level text;
alter table public.reports drop constraint if exists reports_evidence_level_check;
alter table public.reports add constraint reports_evidence_level_check
  check (evidence_level is null or evidence_level in ('suspected', 'verified', 'reproduced')) not valid;
alter table public.reports validate constraint reports_evidence_level_check;

create table if not exists public.attention_starts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  -- The reports of one fix (one pull request).
  report_ids uuid[] not null check (cardinality(report_ids) between 1 and 200),
  tier text not null check (tier in ('low', 'high', 'unknown')),
  kind text not null check (kind in ('week', 'security_extra')),
  started_at timestamptz not null default now()
);
create index if not exists attention_starts_owner_started on public.attention_starts (owner_id, started_at desc);
create index if not exists attention_starts_project on public.attention_starts (project_id);
alter table public.attention_starts enable row level security;
revoke all on public.attention_starts from anon, authenticated;
comment on table public.attention_starts is
  'Automatic fixes the attention budget let start that are likely to need a person. Service role only; written by attention_reserve.';

create or replace function public.attention_week(p_owner uuid)
returns table (project_id uuid, report_id uuid, report_ids uuid[], kind text, minutes integer, started_at timestamptz, in_week boolean, is_open boolean)
language sql
stable
set search_path = pg_catalog, public
as $function$
  select s.project_id, s.report_ids[1], s.report_ids, s.kind,
         -- At least 10 minutes; a pull request whose contract says about 30 or more counts 30.
         case when a.bucket in ('le30', 'gt30') then 30 else 10 end,
         s.started_at,
         s.started_at > now() - interval '7 days',
         coalesce(a.unfinished, false) or w.working or s.started_at > now() - interval '30 minutes'
    from public.attention_starts s
    left join lateral (
      select case when f.expectation ->> 'version' = '1' then f.expectation ->> 'bucket' end as bucket,
             coalesce(f.merged_at is null and f.shipped_at is null
               and (f.status in ('queued', 'pending', 'running') or (f.pr_url is not null and coalesce(f.pr_state, 'open') in ('open', 'draft'))), false) as unfinished
        from public.fix_attempts f
       where f.report_id = any (s.report_ids)
         and f.created_at >= s.started_at - interval '5 minutes'
         and (f.pr_url is not null or f.status in ('queued', 'pending', 'running'))
       order by (f.pr_url is not null) desc, f.created_at desc
       limit 1
    ) a on true
    cross join lateral (
      select exists (select 1 from public.fix_dispatch_jobs j where j.report_id = any (s.report_ids) and j.status in ('queued', 'running') and j.created_at > now() - interval '6 hours')
          or exists (select 1 from public.work_claims c where c.report_id = any (s.report_ids) and c.status = 'active' and c.lease_until > now()) as working
    ) w
   where s.owner_id = p_owner
     and s.started_at > now() - interval '60 days'
     -- A start that ended with no pull request left nothing to read. The first 30 minutes always count:
     -- its job row may not be written yet.
     and (a.unfinished is not null or w.working or s.started_at > now() - interval '30 minutes');
$function$;
revoke all on function public.attention_week(uuid) from public, anon, authenticated;
grant execute on function public.attention_week(uuid) to service_role;

-- One start: 'counted' (it already counts this week: a retry is the same reading), 'week', 'security_extra',
-- or 'full'. p_force records a fix that has already started (a lane's claim) and never answers 'full'.
create or replace function public.attention_reserve(
  p_owner uuid,
  p_project uuid,
  p_report_ids uuid[],
  p_tier text,
  p_limit integer,
  p_security boolean default false,
  p_security_max integer default 2,
  p_force boolean default false
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_used integer;
  v_open integer;
  v_kind text;
begin
  if p_owner is null or p_project is null or coalesce(cardinality(p_report_ids), 0) = 0 or p_limit is null then
    raise exception 'attention_reserve: owner, project, reports and limit are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('attention:' || p_owner::text, 0));
  if exists (select 1 from public.attention_week(p_owner) w where w.in_week and w.report_ids && p_report_ids) then
    return 'counted';
  end if;
  select coalesce(sum(w.minutes) filter (where w.kind = 'week' and w.in_week), 0),
         count(*) filter (where w.kind = 'security_extra' and w.is_open)
    into v_used, v_open
    from public.attention_week(p_owner) w;
  if v_used + 10 <= p_limit then
    v_kind := 'week';
  elsif p_security and v_open < least(coalesce(p_security_max, 0), 2) then
    v_kind := 'security_extra';
  elsif p_force then
    v_kind := 'week';
  else
    return 'full';
  end if;
  insert into public.attention_starts (owner_id, project_id, report_ids, tier, kind)
  values (p_owner, p_project, p_report_ids, p_tier, v_kind);
  return v_kind;
end;
$function$;
revoke all on function public.attention_reserve(uuid, uuid, uuid[], text, integer, boolean, integer, boolean) from public, anon, authenticated;
grant execute on function public.attention_reserve(uuid, uuid, uuid[], text, integer, boolean, integer, boolean) to service_role;

-- ── Accepted, never read ─────────────────────────────────────────────────────

alter table public.fix_hold_decisions drop constraint if exists fix_hold_decisions_outcome_check;
alter table public.fix_hold_decisions
  add constraint fix_hold_decisions_outcome_check
  check (outcome in ('fine', 'needs_fix', 'accepted_unread', 'accepted_sample')) not valid;
alter table public.fix_hold_decisions validate constraint fix_hold_decisions_outcome_check;

create or replace function public.record_hold_decision(
  p_fix_attempt_id uuid,
  p_outcome text,
  p_user uuid,
  p_note text default null,
  p_evidence text default 'console_unverified',
  p_proof_id uuid default null,
  p_read_via text default null
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_project uuid;
  v_head text;
  v_shipped timestamptz;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_read_via text := case when p_outcome = 'fine' then p_read_via else null end;
  v_accept boolean := p_outcome in ('accepted_unread', 'accepted_sample');
  v_inserted boolean;
begin
  if p_outcome is null or p_outcome not in ('fine', 'needs_fix', 'accepted_unread', 'accepted_sample') then
    raise exception 'record_hold_decision: outcome must be fine, needs_fix, accepted_unread or accepted_sample';
  end if;
  if p_user is null then
    raise exception 'record_hold_decision: a person decides (user required)';
  end if;
  if p_evidence is null or p_evidence not in ('person_verified', 'console_unverified', 'agent_account') then
    raise exception 'record_hold_decision: evidence must be person_verified, console_unverified or agent_account';
  end if;
  if p_evidence = 'person_verified' and p_proof_id is null then
    raise exception 'record_hold_decision: person_verified needs a proof';
  end if;
  -- "Fine" lets a held fix ship: only a verified person says it.
  if p_outcome = 'fine' and p_evidence <> 'person_verified' then
    raise exception 'record_hold_decision: fine needs a verified person';
  end if;
  if v_accept and p_evidence <> 'person_verified' then
    raise exception 'record_hold_decision: accepting without reading needs a verified person';
  end if;
  -- A "fine" always says how the diff was read, in the same statement (never null: null reads as cleared).
  if p_outcome = 'fine' and (v_read_via is null or v_read_via not in ('console', 'github_review', 'not_required', 'none')) then
    raise exception 'record_hold_decision: fine needs read_via (console, github_review, not_required or none)';
  end if;

  select a.project_id, a.commit_sha, a.shipped_at into v_project, v_head, v_shipped
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;
  -- Accepting is for what already shipped: it never lets anything ship.
  if v_accept and v_shipped is null then
    return 'not_shipped';
  end if;

  insert into public.fix_hold_decisions as h (fix_attempt_id, project_id, outcome, note, decided_by, decided_at, evidence, head_sha, proof_id, read_via)
  values (p_fix_attempt_id, v_project, p_outcome, v_note, p_user, now(), p_evidence, v_head,
          case when p_evidence = 'person_verified' then p_proof_id else null end, v_read_via)
  on conflict (fix_attempt_id) do update
    set outcome = excluded.outcome,
        note = excluded.note,
        decided_by = excluded.decided_by,
        decided_at = excluded.decided_at,
        evidence = excluded.evidence,
        head_sha = excluded.head_sha,
        proof_id = excluded.proof_id,
        read_via = excluded.read_via,
        updated_at = now()
    -- Accepting without reading never replaces what a verified person decided after reading this head.
    where not v_accept
       or h.evidence <> 'person_verified'
       or h.head_sha is distinct from excluded.head_sha
       or (h.outcome = 'fine' and h.read_via = 'none')
  returning (xmax = 0) into v_inserted;
  if v_inserted is null then
    return 'already_decided';
  end if;
  return case when v_inserted then 'inserted' else 'updated' end;
end;
$function$;
revoke all on function public.record_hold_decision(uuid, text, uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_hold_decision(uuid, text, uuid, text, text, uuid, text) to service_role;

-- 'aged_out' is fold-holds.ts holdState's rule, for the rows the 30-day list leaves out. A revert settles
-- a fix: it is no longer in the app.
create or replace function public.held_ship_marks(p_project uuid, p_before timestamptz)
returns table (fix_attempt_id uuid, mark text)
language sql
stable
set search_path = pg_catalog, public
as $function$
  select distinct a.id, 'reverted'
    from public.fix_attempts a
    join public.fix_regressions g on g.fix_attempt_id = a.id and g.revert_state = 'pr_merged'
   where a.project_id = p_project
     and a.merged_via_pr_number is not null
  union all
  select a.id, 'aged_out'
    from public.fix_attempts a
   where a.project_id = p_project
     and a.shipped_at < p_before
     and a.merged_via_pr_number is not null
     and a.merged_via_pr_number is distinct from a.pr_number
     and (select r.verdict from public.fix_reviews r
           where r.fix_attempt_id = a.id and r.status = 'completed' and r.verdict is not null
           order by r.completed_at desc nulls last limit 1) in ('hold', 'fix_first')
     and not exists (select 1 from public.fix_hold_decisions d
           where d.fix_attempt_id = a.id and d.evidence = 'person_verified'
             and d.head_sha is not distinct from a.commit_sha
             and not (d.outcome = 'fine' and d.read_via is not distinct from 'none'))
     and not exists (select 1 from public.fix_regressions g
           where g.fix_attempt_id = a.id and g.revert_state = 'pr_merged');
$function$;
revoke all on function public.held_ship_marks(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.held_ship_marks(uuid, timestamptz) to service_role;

create table if not exists public.held_fix_samples (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  started_by uuid not null references auth.users (id) on delete cascade,
  -- "At most this share may be faulty", as the person chose it.
  max_faulty numeric(4, 3) not null check (max_faulty > 0 and max_faulty < 1),
  -- Every fix the claim covers, and the random ones to read, fixed at the start.
  population uuid[] not null check (cardinality(population) between 1 and 2000),
  sample uuid[] not null check (cardinality(sample) >= 1 and sample <@ population),
  started_at timestamptz not null default now(),
  accepted_at timestamptz,
  proof_id uuid
);
create index if not exists held_fix_samples_project on public.held_fix_samples (project_id, started_at desc);
alter table public.held_fix_samples enable row level security;
revoke all on public.held_fix_samples from anon, authenticated;
comment on table public.held_fix_samples is
  'Acceptance samples of an app''s unread low and medium risk shipped fixes. Service role only.';
