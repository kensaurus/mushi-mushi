-- =============================================================================
-- reports.recommended_skills_meta + recommendation precision (read-only)
--
-- classify-report recommended a skill for almost every report: its bar was a cosine
-- of 0.65, which text-embedding-3-small never reaches (best match per report, 40
-- recent reports on 2026-12-06: median 0.395, max 0.473), so 480 of 546
-- recommendations were a hard-coded `debug-error` default. The recommender is now a
-- sieve (_shared/skill-recommend.ts): a skill only when the best match clears a
-- floor and stands a margin clear of the runner-up, otherwise nothing.
--
-- 1. reports.recommended_skills_meta records each decision so the bar can be
--    re-tuned: path (vector | none | embedding_failed | match_failed), reason, top and
--    runner-up similarity, floor and margin used, embedding model, the top 5
--    candidates (slug + similarity) and decided_at. Written in the same update as
--    reports.recommended_skills, never apart from it.
-- 2. public.skill_recommendation_outcomes: one row per skill recommended by the
--    vector path, with whether it was used on that report: a skill_pipeline_run on
--    the report with that root skill, or a skill_run of that skill whose current or
--    past round is the report. Only runs started at or after the recommendation
--    count: a skill run's own round report is classified after the run starts, and
--    recommending that run's skill back to it is not a use.
-- 3. public.skill_recommendation_precision(project, since): "recommended N, used M"
--    per skill, for the console to read through the service role later.
--
-- ADDITIVE: a nullable column, a view and a stable SQL function. No trigger, no
-- backfill: rows decided before this migration keep a NULL meta and are left out
-- of the view, so the old keyword defaults never count as recommendations.
-- Apply BEFORE deploying the classify-report that writes the column (an update
-- naming an unknown column fails, so that function writes no recommendation
-- until this lands; nothing else breaks).
--
-- ROLLBACK:
--   drop function if exists public.skill_recommendation_precision(uuid, timestamptz);
--   drop view if exists public.skill_recommendation_outcomes;
--   alter table public.reports drop column if exists recommended_skills_meta;
-- Verify after apply:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'reports'
--      and column_name = 'recommended_skills_meta';                           -- 1 row
--   select * from public.skill_recommendation_precision(null, now() - interval '7 days');
-- =============================================================================

alter table public.reports
  add column if not exists recommended_skills_meta jsonb;

comment on column public.reports.recommended_skills_meta is
  'How classify-report decided reports.recommended_skills (_shared/skill-recommend.ts): '
  '{version, path vector|none|embedding_failed|match_failed, reason, model, floor, margin, '
  'top_similarity, second_similarity, picked, candidates [{slug, similarity}] (top 5), decided_at, error?}. '
  'NULL on reports decided before 2026-12-08 (keyword defaults).';

create or replace view public.skill_recommendation_outcomes
with (security_invoker = true) as
select r.id as report_id,
       r.project_id,
       rec.item ->> 'slug' as skill_slug,
       rec.ord::integer as rank,
       (
         select (c ->> 'similarity')::double precision
           from jsonb_array_elements(coalesce(r.recommended_skills_meta -> 'candidates', '[]'::jsonb)) c
          where c ->> 'slug' = rec.item ->> 'slug'
          limit 1
       ) as similarity,
       (r.recommended_skills_meta ->> 'decided_at')::timestamptz as recommended_at,
       exists (
         select 1
           from public.skill_runs sr
          where sr.project_id = r.project_id
            and sr.skill_slug = rec.item ->> 'slug'
            and sr.created_at >= (r.recommended_skills_meta ->> 'decided_at')::timestamptz
            and (
              sr.current_report_id = r.id
              or sr.history @> jsonb_build_array(jsonb_build_object('reportId', r.id::text))
            )
       ) as used_by_skill_run,
       exists (
         select 1
           from public.skill_pipeline_runs pr
          where pr.report_id = r.id
            and pr.root_skill_slug = rec.item ->> 'slug'
            and pr.created_at >= (r.recommended_skills_meta ->> 'decided_at')::timestamptz
       ) as used_by_pipeline
  from public.reports r
 cross join lateral jsonb_array_elements(
         case when jsonb_typeof(r.recommended_skills) = 'array' then r.recommended_skills else '[]'::jsonb end
       ) with ordinality as rec(item, ord)
 where r.recommended_skills_meta ->> 'path' = 'vector';

revoke all on public.skill_recommendation_outcomes from anon, authenticated;

comment on view public.skill_recommendation_outcomes is
  'One row per skill the classify-report vector path recommended for a report, and whether it was used '
  'on that report (a skill_pipeline_run with that root skill, or a skill_run of that skill whose current or '
  'past round is the report), counting only runs started at or after the recommendation.';

create or replace function public.skill_recommendation_precision(
  p_project_id uuid default null,
  p_since timestamptz default now() - interval '90 days'
)
returns table (
  skill_slug text,
  recommended integer,
  used integer,
  used_by_skill_run integer,
  used_by_pipeline integer,
  last_recommended_at timestamptz
)
language sql
stable
security invoker
set search_path = pg_catalog, public
as $$
  select o.skill_slug,
         count(*)::integer as recommended,
         count(*) filter (where o.used_by_skill_run or o.used_by_pipeline)::integer as used,
         count(*) filter (where o.used_by_skill_run)::integer as used_by_skill_run,
         count(*) filter (where o.used_by_pipeline)::integer as used_by_pipeline,
         max(o.recommended_at) as last_recommended_at
    from public.skill_recommendation_outcomes o
   where (p_project_id is null or o.project_id = p_project_id)
     and o.recommended_at >= p_since
   group by o.skill_slug
   order by count(*) desc, o.skill_slug
$$;

revoke all on function public.skill_recommendation_precision(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.skill_recommendation_precision(uuid, timestamptz) to service_role;

comment on function public.skill_recommendation_precision(uuid, timestamptz) is
  '"Recommended N, used M" per skill from skill_recommendation_outcomes, for one project (or all) since a time. '
  'Read-only; service role only.';
