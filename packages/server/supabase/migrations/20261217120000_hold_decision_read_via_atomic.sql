-- Review r4 P0-1, completion review 2026-12-15: a verified "fine" and how the person read the diff
-- (read_via) are written in one statement.
--
-- Before: record_hold_decision wrote the "fine" with read_via null, and the route set read_via in a
-- separate UPDATE. Readers (fold-holds holdState, the merge path, the Mushi check) map null to
-- "cleared", so a failed or not-yet-run UPDATE let a high-risk "fine" given without opening the
-- diff clear the hold: the silent fail-open this repo keeps seeing.
--
-- Now: record_hold_decision takes p_read_via and stores it with the decision. A "fine" without
-- one is refused, so a new "fine" can never be stored with read_via null. Rows from before
-- 20261217100000 keep null (decided under the earlier rule).
--
-- Rollback: restore the 6-argument record_hold_decision from 20261216180000 and drop this one.

drop function if exists public.record_hold_decision(uuid, text, uuid, text);
drop function if exists public.record_hold_decision(uuid, text, uuid, text, text, uuid);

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
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_read_via text := case when p_outcome = 'fine' then p_read_via else null end;
  v_inserted boolean;
begin
  if p_outcome is null or p_outcome not in ('fine', 'needs_fix') then
    raise exception 'record_hold_decision: outcome must be fine or needs_fix';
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
  -- A "fine" always says how the diff was read, in the same statement (never null: null reads as cleared).
  if p_outcome = 'fine' and (v_read_via is null or v_read_via not in ('console', 'github_review', 'not_required', 'none')) then
    raise exception 'record_hold_decision: fine needs read_via (console, github_review, not_required or none)';
  end if;

  select a.project_id, a.commit_sha into v_project, v_head
    from public.fix_attempts a
   where a.id = p_fix_attempt_id;
  if not found then
    return 'no_attempt';
  end if;

  insert into public.fix_hold_decisions (fix_attempt_id, project_id, outcome, note, decided_by, decided_at, evidence, head_sha, proof_id, read_via)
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
  returning (xmax = 0) into v_inserted;
  return case when v_inserted then 'inserted' else 'updated' end;
end;
$function$;

revoke all on function public.record_hold_decision(uuid, text, uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_hold_decision(uuid, text, uuid, text, text, uuid, text) to service_role;
