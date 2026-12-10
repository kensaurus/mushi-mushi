-- =============================================================================
-- Migration: 20261216150000_fix_hold_person_decisions
-- Purpose:   A fix the AI review held (hold or "fix first") ships only after a
--            person decided it (review r3 P0-2, D22 as changed by the lead, on
--            the owner's delegation, 2026-12-10). A fold agent's "Resolved <id>"
--            line in a batch PR no longer clears a hold; only a person's
--            decision from a signed-in console session does.
--
--            31 days to 2026-12-10: 202 held fixes shipped inside batch PRs with
--            no person deciding; 49 of them touched a high-risk path
--            (quality-gate.ts pathRisk), 5 of those came back.
--
--   fix_hold_decisions     one row per fix attempt: a person's decision on its
--                          hold, 'fine' (it may ship) or 'needs_fix', an
--                          optional note, who, when, how that was known
--                          (console_session only: the API refuses an API key,
--                          MCP and an automated or unverified console), and the
--                          head it was made on. A decision on an older commit
--                          does not clear a newer head (fold-holds.ts
--                          personClearedHold). A later decision replaces the
--                          row; the audit log keeps each one (fix.reviewed).
--
--            Its own table, not columns on fix_decisions (ADR 0124): that table
--            records who decided the final merge, fold or close, counted from
--            its deploy with nothing backfilled, one row per attempt ranked by
--            outcome. 182 of the 202 held ships have no fix_decisions row, and a
--            person reading a fix after a fold agent shipped it is not who
--            decided the ship. So fix_outcome_baseline, report_repair and the
--            trust maths are unchanged by a hold decision.
--
--   record_hold_decision(attempt, outcome, user, note)
--                          the one writer (upsert on the attempt, pinned to its
--                          current head). Service role only; the edge API checks
--                          the session is a person's first.
--
--   fix_decisions.override / override_reason
--                          "Merge anyway": a person merged a fix past the AI
--                          review's hold or "fix first" from the console, with a
--                          one-line reason ('merge_over_review'). Set only on the
--                          person's own merge decision (decided_by_kind person,
--                          console_session); the rest of the ADR 0124 row is as
--                          record_fix_decision wrote it.
--
-- Rollback (only the edge functions read these objects):
--   drop function if exists public.record_hold_decision(uuid, text, uuid, text);
--   drop table if exists public.fix_hold_decisions;
--   alter table public.fix_decisions drop column if exists override, drop column if exists override_reason;
-- =============================================================================

create table if not exists public.fix_hold_decisions (
  fix_attempt_id uuid primary key references public.fix_attempts(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  outcome text not null check (outcome in ('fine', 'needs_fix')),
  note text check (note is null or char_length(note) <= 2000),
  decided_by uuid not null,
  decided_at timestamptz not null default now(),
  evidence text not null default 'console_session' check (evidence in ('console_session')),
  -- The attempt's head (fix_attempts.commit_sha) when the person decided.
  head_sha text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists fix_hold_decisions_project_decided
  on public.fix_hold_decisions (project_id, decided_at desc);

alter table public.fix_hold_decisions enable row level security;
revoke all on public.fix_hold_decisions from anon, authenticated;

comment on table public.fix_hold_decisions is
  'D22 (review r3 P0-2): a person''s decision on the AI review''s hold of a fix attempt, fine or needs_fix, pinned to the attempt''s head. Clears the hold only with evidence console_session on the head being shipped (fold-holds.ts personClearedHold). Service role only. Separate from fix_decisions (ADR 0124), which it never writes.';

create or replace function public.record_hold_decision(
  p_fix_attempt_id uuid,
  p_outcome text,
  p_user uuid,
  p_note text default null
)
returns text
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_project uuid;
  v_head text;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_inserted boolean;
begin
  if p_outcome is null or p_outcome not in ('fine', 'needs_fix') then
    raise exception 'record_hold_decision: outcome must be fine or needs_fix';
  end if;
  if p_user is null then
    raise exception 'record_hold_decision: a person decides (user required)';
  end if;

  select a.project_id, a.commit_sha into v_project, v_head
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;

  insert into public.fix_hold_decisions (fix_attempt_id, project_id, outcome, note, decided_by, decided_at, evidence, head_sha)
  values (p_fix_attempt_id, v_project, p_outcome, v_note, p_user, now(), 'console_session', v_head)
  on conflict (fix_attempt_id) do update
    set outcome = excluded.outcome,
        note = excluded.note,
        decided_by = excluded.decided_by,
        decided_at = excluded.decided_at,
        evidence = excluded.evidence,
        head_sha = excluded.head_sha,
        updated_at = now()
  returning (xmax = 0) into v_inserted;
  return case when v_inserted then 'inserted' else 'updated' end;
end;
$function$;

revoke all on function public.record_hold_decision(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_hold_decision(uuid, text, uuid, text) to service_role;

-- ── "Merge anyway" on the person's merge decision ───────────────────────────

alter table public.fix_decisions
  add column if not exists override text check (override in ('merge_over_review')),
  add column if not exists override_reason text check (override_reason is null or char_length(override_reason) <= 500);

comment on column public.fix_decisions.override is
  'merge_over_review: a person merged this fix past the AI review''s hold or "fix first" from the console (Merge anyway, D22), with override_reason. Only on a person''s console_session merge decision.';
