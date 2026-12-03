/*
FILE: 20261202260000_prompt_and_cross_app_reads.sql
PURPOSE: Narrow two read paths to what their callers need.

1. prompt_versions is read by server code only (service_role). The console
   reads prompts through GET /v1/admin/prompt-lab, which lists the default
   prompts plus the caller's own projects' versions, and nothing for a caller
   with no project (_shared/prompt-stages.ts promptLabVisibilityFilter). The
   table no longer answers the anon and authenticated roles directly.
   RLS stays on; with no policy and no grant, those roles read nothing.

2. mushi_get_my_cross_app_reports returns a tester's own reports without
   app_domain. That field was taken from another project's API-key telemetry
   (project_api_keys.last_seen_origin), which is that project's data, not the
   tester's. It also read project_api_keys.revoked, a column that does not
   exist (the table has revoked_at), so the function failed for every caller.
   The SDK widget already falls back to the app's initials when app_domain is
   absent. Limit and offset are clamped here as well as in the route.
*/

-- 1. prompt_versions: server-only reads -------------------------------------
drop policy if exists "owner_select_prompt_versions" on public.prompt_versions;
revoke all on table public.prompt_versions from anon, authenticated;
alter table public.prompt_versions enable row level security;

-- 2. Cross-app reports without another project's key telemetry --------------
create or replace function public.mushi_get_my_cross_app_reports(
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_tester_id uuid;
  v_rows      jsonb;
begin
  select id into v_tester_id
  from public.mushi_testers
  where auth_user_id = auth.uid()
  limit 1;

  if v_tester_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_a_tester', 'reports', '[]'::jsonb);
  end if;

  select jsonb_agg(row_to_json(q)) into v_rows
  from (
    select
      r.id,
      left(r.id::text, 8) as short_id,
      coalesce(
        nullif(btrim(r.summary), ''),
        nullif(left(btrim(r.description), 80), '')
      ) as title,
      r.category,
      r.status,
      r.created_at,
      r.updated_at,
      p.id   as project_id,
      p.name as app_name,
      p.slug as app_slug
    from public.reports r
    left join public.projects p on p.id = r.project_id
    where r.tester_id = v_tester_id
    order by r.created_at desc
    limit  greatest(least(coalesce(p_limit, 50), 200), 0)
    offset greatest(coalesce(p_offset, 0), 0)
  ) q;

  return jsonb_build_object(
    'ok',      true,
    'reports', coalesce(v_rows, '[]'::jsonb)
  );
end;
$function$;

revoke execute on function public.mushi_get_my_cross_app_reports(integer, integer) from public, anon;
grant execute on function public.mushi_get_my_cross_app_reports(integer, integer) to authenticated;

notify pgrst, 'reload schema';
