-- =============================================================================
-- Widget switch: turn the SDK widget off on customers' sites (ADR 0122)
--
-- The kill switches of ADR 0092 stop Mushi's own work (fixes, dispatch, merges,
-- AI calls). Nothing could stop the SDK on a customer's site: a bad web SDK
-- release that reached `@mushi-mushi/web@1` script tags ran until the npm tag
-- moved and jsDelivr's 12 h cache expired.
--
-- A project row (the app's owner or admin) or the platform row (the Mushi
-- operator) can now pause the widget, for every SDK version or for listed
-- versions only. GET /v1/sdk/config then carries `paused`, and an SDK that
-- knows the field unmounts and stays off until a later config says otherwise.
-- It fails open: when the switch cannot be read the field is left out, so a
-- Mushi outage never removes anyone's widget.
--
-- Additive: new columns with defaults that mean "on", and a new setter.
-- safety_set_switches is unchanged (a new argument would add an overload).
-- Down-path: drop function public.safety_set_widget_switch(uuid, uuid, boolean, text[], text);
--            alter table public.automation_switches drop column widget_paused,
--              drop column widget_paused_versions, drop column widget_reason, drop column widget_updated_at;
-- =============================================================================

alter table public.automation_switches
  add column if not exists widget_paused boolean not null default false,
  add column if not exists widget_paused_versions text[],
  add column if not exists widget_reason text,
  add column if not exists widget_updated_at timestamptz;

alter table public.automation_switches drop constraint if exists automation_switches_widget_versions;
alter table public.automation_switches
  add constraint automation_switches_widget_versions check (
    widget_paused_versions is null
    or (cardinality(widget_paused_versions) between 1 and 20
        and array_to_string(widget_paused_versions, ' ') ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?( [0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?)*$')
  );

alter table public.safety_events drop constraint if exists safety_events_kind_check;
alter table public.safety_events
  add constraint safety_events_kind_check
  check (kind in ('stop_tripped', 'stop_reset', 'switch_changed', 'settings_changed', 'widget_switch_changed'));

comment on column public.automation_switches.widget_paused is
  'ADR 0122: true = the SDK widget stays off on the sites of this app (platform row: every app), read by GET /v1/sdk/config.';
comment on column public.automation_switches.widget_paused_versions is
  'ADR 0122: the SDK versions the pause covers; null = every version.';

-- Set the widget switch (platform when p_project is null). The API checks who may.
create or replace function public.safety_set_widget_switch(
  p_project uuid, p_actor uuid, p_paused boolean, p_versions text[], p_reason text
) returns public.automation_switches
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old public.automation_switches;
  v_row public.automation_switches;
  v_versions text[] := case when p_paused and cardinality(p_versions) > 0 then p_versions else null end;
begin
  if p_actor is null then
    raise exception 'safety_set_widget_switch: a person must change a switch' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    raise exception 'safety_set_widget_switch: say why (at least 5 characters)' using errcode = '22023';
  end if;
  select * into v_old from public.automation_switches a
   where coalesce(a.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_project, '00000000-0000-0000-0000-000000000000'::uuid);
  insert into public.automation_switches (project_id, widget_paused, widget_paused_versions, widget_reason, widget_updated_at, updated_by, updated_at)
  values (p_project, coalesce(p_paused, false), v_versions, left(btrim(p_reason), 500), now(), p_actor, now())
  on conflict ((coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update
     set widget_paused = excluded.widget_paused, widget_paused_versions = excluded.widget_paused_versions,
         widget_reason = excluded.widget_reason, widget_updated_at = excluded.widget_updated_at,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at
  returning * into v_row;
  insert into public.safety_events (project_id, kind, actor_id, reason, detail)
  values (p_project, 'widget_switch_changed', p_actor, v_row.widget_reason, jsonb_build_object(
    'scope', case when p_project is null then 'platform' else 'project' end,
    'before', jsonb_build_object('paused', coalesce(v_old.widget_paused, false), 'versions', v_old.widget_paused_versions),
    'after', jsonb_build_object('paused', v_row.widget_paused, 'versions', v_row.widget_paused_versions)));
  return v_row;
end;
$$;

revoke all on function public.safety_set_widget_switch(uuid, uuid, boolean, text[], text) from public, anon, authenticated;
grant execute on function public.safety_set_widget_switch(uuid, uuid, boolean, text[], text) to service_role;
