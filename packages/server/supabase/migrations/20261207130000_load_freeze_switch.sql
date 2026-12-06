-- =============================================================================
-- Load freeze: a fifth platform switch (ADR 0092)
--
-- While the database host is short of memory the operator freezes test suites
-- and bulk runs against production. Until now that freeze was a sentence in an
-- agents' rules file, and the e2e suite was started against production twice
-- while it was on. The freeze is now data: the platform automation_switches row
-- carries load_frozen, GET /health reports it (loadFreeze), and the e2e suite
-- refuses a production target unless /health says loadFreeze false and the
-- database memory is ok (examples/e2e-dogfood/tests/prod-guard.ts).
--
-- Only the operator sets or lifts it, in the console (Health > Safety stops),
-- with a reason. safety_set_switches writes the safety_events row with before
-- and after, as for the other four switches.
--
-- Additive: one column with a default that means "not frozen". The setter
-- gains p_load_freeze with default null (null keeps the stored value), so a
-- caller that sends the old seven arguments by name keeps working; the old
-- seven-argument signature is dropped so there is one function, not two.
-- Down-path: drop function public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text, boolean);
--            re-create the seven-argument version from 20261202230000;
--            alter table public.automation_switches drop column load_frozen;
-- =============================================================================

alter table public.automation_switches
  add column if not exists load_frozen boolean not null default false;

comment on column public.automation_switches.load_frozen is
  'Load freeze (platform row only): true = no test suites or bulk runs against production. GET /health reports it as loadFreeze.';

drop function if exists public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text);

create or replace function public.safety_set_switches(
  p_project uuid, p_actor uuid, p_fix boolean, p_dispatch boolean, p_merge boolean, p_llm boolean, p_reason text,
  p_load_freeze boolean default null
) returns public.automation_switches
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.automation_switches;
  v_row public.automation_switches;
  v_freeze boolean;
begin
  if p_actor is null then
    raise exception 'safety_set_switches: a person must change a switch' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'safety_set_switches: say why (at least 5 characters)' using errcode = '22023';
  end if;
  if p_load_freeze is not null and p_project is not null then
    raise exception 'safety_set_switches: the load freeze is a platform switch' using errcode = '22023';
  end if;
  select * into v_old from public.automation_switches a
   where coalesce(a.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_project, '00000000-0000-0000-0000-000000000000'::uuid);
  v_freeze := coalesce(p_load_freeze, v_old.load_frozen, false);
  insert into public.automation_switches (project_id, fix_paused, dispatch_paused, merge_paused, llm_paused, load_frozen, reason, updated_by, updated_at)
  values (p_project, coalesce(p_fix, false), coalesce(p_dispatch, false), coalesce(p_merge, false), coalesce(p_llm, false),
          v_freeze, left(btrim(p_reason), 500), p_actor, now())
  on conflict ((coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update
     set fix_paused = excluded.fix_paused, dispatch_paused = excluded.dispatch_paused,
         merge_paused = excluded.merge_paused, llm_paused = excluded.llm_paused,
         load_frozen = excluded.load_frozen,
         reason = excluded.reason, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  returning * into v_row;
  insert into public.safety_events (project_id, kind, actor_id, reason, detail)
  values (p_project, 'switch_changed', p_actor, v_row.reason, jsonb_build_object(
    'scope', case when p_project is null then 'platform' else 'project' end,
    'before', jsonb_build_object('fix', coalesce(v_old.fix_paused, false), 'dispatch', coalesce(v_old.dispatch_paused, false),
                                 'merge', coalesce(v_old.merge_paused, false), 'llm', coalesce(v_old.llm_paused, false),
                                 'load_freeze', coalesce(v_old.load_frozen, false)),
    'after', jsonb_build_object('fix', v_row.fix_paused, 'dispatch', v_row.dispatch_paused, 'merge', v_row.merge_paused,
                                'llm', v_row.llm_paused, 'load_freeze', v_row.load_frozen)));
  -- A project switch's audit row is written by the API before this call
  -- (requireAudit, ADR 0090). The platform row has no project: its record is
  -- the safety_events row above.
  return v_row;
end;
$$;

revoke all on function public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.safety_set_switches(uuid, uuid, boolean, boolean, boolean, boolean, text, boolean) to service_role;
