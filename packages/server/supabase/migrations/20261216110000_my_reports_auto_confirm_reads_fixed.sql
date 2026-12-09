-- My reports across apps shows an automatic confirmation as "fixed" until the reporter confirms (2026-12-09).
--
-- fix-verifier now moves a live fix proven by an acceptance check or a stopped Sentry signal to
-- `verified` (resolution.kind acceptance | signal) without asking the reporter (ADR 0139). The
-- widget's own inbox keeps showing such a report as `fixed`, so the reporter can still say
-- "it works" or "not yet" (reporter-fix-notice.ts reporterFacingStatus). This RPC returned the
-- raw status, so the cross-app list would have said the reporter confirmed it. Same rule here.
--
-- Replaces the function body only; same signature and attributes.
-- Rollback: re-apply the previous definition (20261202260000_prompt_and_cross_app_reads.sql).

CREATE OR REPLACE FUNCTION public.mushi_get_my_cross_app_reports(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      -- An automatic confirmation (an acceptance check or a stopped signal) the reporter has not
      -- confirmed reads `fixed` to them, as the widget inbox does (reporterFacingStatus, ADR 0139).
      case when r.status = 'verified' and r.verified_at is null
                and r.custom_metadata #>> '{resolution,kind}' in ('acceptance', 'signal')
           then 'fixed' else r.status end as status,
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
