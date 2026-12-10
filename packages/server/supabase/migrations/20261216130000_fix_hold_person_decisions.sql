-- =============================================================================
-- Migration: 20261216130000_fix_hold_person_decisions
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
--   fix_decisions.hold_*   the person's decision on the hold of this attempt:
--                          outcome 'fine' (it may ship) or 'needs_fix', an
--                          optional note, who, when, how that was known
--                          (console_session only today: the API refuses an
--                          automated or unverified console), and the head it
--                          was made on. A decision on an older commit does not
--                          clear a newer head (fold-holds.ts personClearedHold).
--
--            These columns sit beside the ADR 0124 record and never rewrite
--            it: a person reading a fix after a fold agent shipped it does not
--            make the person "who decided" the ship (decided_by_kind stays
--            fold_agent), so fix_outcome_baseline, report_repair and the trust
--            maths are unchanged by a review after the fact.
--
--   record_hold_decision(attempt, outcome, user, note)
--                          the one writer. With no fix_decisions row yet:
--                            - not shipped: the person's decision is the
--                              decision (fine = folded, needs_fix = rejected),
--                              decided_by_kind person, console_session;
--                            - shipped: a row nobody could attribute (external,
--                              none, folded or merged at shipped_at), plus the
--                              hold columns.
--                          With a row: only the hold columns change.
--                          Service role only (the edge API checks the session).
--
-- Rollback (nothing outside the edge functions reads these columns):
--   drop function if exists public.record_hold_decision(uuid, text, uuid, text);
--   alter table public.fix_decisions
--     drop column if exists hold_outcome, drop column if exists hold_note,
--     drop column if exists hold_decided_by, drop column if exists hold_decided_at,
--     drop column if exists hold_evidence, drop column if exists hold_head_sha;
-- =============================================================================

alter table public.fix_decisions
  add column if not exists hold_outcome text check (hold_outcome in ('fine', 'needs_fix')),
  add column if not exists hold_note text check (hold_note is null or char_length(hold_note) <= 2000),
  add column if not exists hold_decided_by uuid,
  add column if not exists hold_decided_at timestamptz,
  add column if not exists hold_evidence text check (hold_evidence in ('console_session')),
  add column if not exists hold_head_sha text;

comment on column public.fix_decisions.hold_outcome is
  'A person''s decision on the AI review''s hold of this attempt (D22, review r3 P0-2): fine (it may ship) or needs_fix. Clears the hold only with hold_evidence console_session and hold_head_sha equal to the attempt''s head (fold-holds.ts personClearedHold). Never rewrites decided_by_kind.';
comment on column public.fix_decisions.hold_evidence is
  'How the hold decision was known to be a person''s: console_session (a signed-in console that reported no automation). API keys, MCP and automated consoles never record one.';

create index if not exists fix_decisions_hold_decided
  on public.fix_decisions (project_id, hold_decided_at desc)
  where hold_outcome is not null;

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
  v_shipped timestamptz;
  v_via integer;
  v_pr integer;
  v_bucket text;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
begin
  if p_outcome not in ('fine', 'needs_fix') then
    raise exception 'record_hold_decision: outcome must be fine or needs_fix';
  end if;
  if p_user is null then
    raise exception 'record_hold_decision: a person decides (user required)';
  end if;

  select a.project_id, a.commit_sha, a.shipped_at, a.merged_via_pr_number, a.pr_number, a.expectation ->> 'bucket'
    into v_project, v_head, v_shipped, v_via, v_pr, v_bucket
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;
  if v_bucket is not null and v_bucket not in ('le2', 'le10', 'le30', 'gt30') then
    v_bucket := null;
  end if;

  perform 1 from public.fix_decisions d where d.fix_attempt_id = p_fix_attempt_id for update;
  if not found then
    insert into public.fix_decisions (
      project_id, fix_attempt_id, decision, decided_by_kind, actor_evidence,
      decided_by_user, decided_at, head_sha, pr_number, promised_bucket, source,
      hold_outcome, hold_note, hold_decided_by, hold_decided_at, hold_evidence, hold_head_sha
    ) values (
      v_project,
      p_fix_attempt_id,
      case
        when v_shipped is not null and v_via is not null then 'folded'
        when v_shipped is not null then 'merged'
        when p_outcome = 'fine' then 'folded'
        else 'rejected'
      end,
      case when v_shipped is not null then 'external' else 'person' end,
      case when v_shipped is not null then 'none' else 'console_session' end,
      case when v_shipped is not null then null else p_user end,
      coalesce(v_shipped, now()),
      v_head,
      coalesce(v_via, v_pr),
      v_bucket,
      'console',
      p_outcome, v_note, p_user, now(), 'console_session', v_head
    )
    on conflict (fix_attempt_id) do nothing;
    if found then
      return 'inserted';
    end if;
  end if;

  update public.fix_decisions
     set hold_outcome = p_outcome,
         hold_note = v_note,
         hold_decided_by = p_user,
         hold_decided_at = now(),
         hold_evidence = 'console_session',
         hold_head_sha = v_head,
         updated_at = now()
   where fix_attempt_id = p_fix_attempt_id;
  return 'updated';
end;
$function$;

revoke all on function public.record_hold_decision(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_hold_decision(uuid, text, uuid, text) to service_role;
