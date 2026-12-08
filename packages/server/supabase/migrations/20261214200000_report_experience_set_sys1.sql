-- =============================================================================
-- reports.experience.sys1: the System One shadow answer (ADR 0131, release flag ebt_sys1_shadow)
--
-- WHY: classify-report asks a decision model (TypeSafe Jev, through OpenRouter) how the person's
-- experience broke, after Stage 2, to measure how often it agrees with the diagnosis. Its answer
-- lives only under experience.sys1 (shape: Sys1Record in _shared/system-one.ts). PostgREST cannot
-- merge jsonb in an update, and a read-then-write from the edge function could overwrite a
-- breakdown a person sets in between. This function sets the one key atomically and keeps every
-- other key. It never touches eb_primary or eb_secondary.
--
-- Needs 20261213300000_reports_experience_breakdown.sql (the experience column).
-- ADDITIVE: one function. Callable by service_role only (classify-report). security invoker:
-- service_role already bypasses RLS, so no definer rights are needed.
--
-- ROLLBACK:
--   drop function if exists public.report_experience_set_sys1(uuid, jsonb);
-- Verify after apply:
--   select proname from pg_proc where proname = 'report_experience_set_sys1';             -- 1 row
--   select has_function_privilege('anon', 'public.report_experience_set_sys1(uuid, jsonb)', 'execute');
--                                                                                         -- false
-- =============================================================================

create or replace function public.report_experience_set_sys1(p_report_id uuid, p_sys1 jsonb)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with changed as (
    update public.reports
       set experience = coalesce(experience, '{}'::jsonb) || jsonb_build_object('sys1', p_sys1)
     where id = p_report_id
       and jsonb_typeof(p_sys1) = 'object'
    returning 1
  )
  select exists (select 1 from changed);
$$;

revoke all on function public.report_experience_set_sys1(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.report_experience_set_sys1(uuid, jsonb) to service_role;

comment on function public.report_experience_set_sys1(uuid, jsonb) is
  'Sets reports.experience.sys1 (System One shadow answer, ADR 0131) and keeps every other key. Service role only.';
