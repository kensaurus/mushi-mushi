-- =============================================================================
-- Clear the pre-sieve skill picks, reversibly (2026-12-08, owner-approved 2026-12-06:
-- "sure clear the recommendation is fine").
--
-- Before 20261208150000 classify-report filled reports.recommended_skills from a
-- hard-coded keyword map for almost every report (480 of 546 were `debug-error`),
-- so the console still shows those picks as Mushi's recommendation. They were never
-- a vector match (_shared/skill-recommend.ts). This keeps each old pick and clears it:
--   recommended_skills_meta := {"path": "legacy_keyword", "skills": <old value>}
--   recommended_skills      := []
-- Only the keyword map's defaults are touched (lead, 2026-12-06): a non-empty array, NO meta
-- (decided before the sieve), and every pick's rationale starts with "Default recommendation for "
-- (546 rows on 2026-12-06). A pick with its own rationale (an earlier vector match) stays shown,
-- and a row the sieve already decided has a meta and is left alone. The
-- precision view (skill_recommendation_outcomes) reads path = 'vector' only, so
-- the old picks never count as recommendations either way.
--
-- At most 500 rows per UPDATE, looping until none are left. Replica mode for this
-- transaction only: the reports_updated_at trigger would otherwise stamp updated_at
-- on every row and reorder "recently updated" lists; only these two columns change,
-- so no status trigger has anything to do. Before and after counts are raised as
-- notices. Re-running finds nothing to do.
--
-- Apply AFTER 20261208150000 and the classify-report deploy that writes the meta.
--
-- ROLLBACK (restores every cleared pick, then drops the marker):
--   begin;
--   set local session_replication_role = replica;
--   update public.reports
--      set recommended_skills = recommended_skills_meta -> 'skills',
--          recommended_skills_meta = null
--    where recommended_skills_meta ->> 'path' = 'legacy_keyword';
--   commit;
-- Verify after apply:
--   select count(*) from public.reports
--    where recommended_skills_meta is null
--      and jsonb_typeof(recommended_skills) = 'array' and recommended_skills <> '[]'::jsonb
--      and not exists (select 1 from jsonb_array_elements(recommended_skills) e
--                       where coalesce(e ->> 'rationale', '') not like 'Default recommendation for %');  -- 0
--   select count(*) from public.reports
--    where recommended_skills_meta ->> 'path' = 'legacy_keyword';                         -- the before count
-- =============================================================================

do $$
declare
  v_before integer;
  v_batch integer;
  v_total integer := 0;
  v_left integer;
  v_legacy integer;
begin
  set local session_replication_role = replica;

  select count(*) into v_before
    from public.reports
   where recommended_skills_meta is null
     and jsonb_typeof(recommended_skills) = 'array'
     and recommended_skills <> '[]'::jsonb
     and not exists (
       select 1 from jsonb_array_elements(recommended_skills) e
        where coalesce(e ->> 'rationale', '') not like 'Default recommendation for %'
     );
  raise notice 'keyword-map default picks before the sieve, still shown: %', v_before;

  loop
    with todo as (
      select id
        from public.reports
       where recommended_skills_meta is null
         and jsonb_typeof(recommended_skills) = 'array'
         and recommended_skills <> '[]'::jsonb
         and not exists (
           select 1 from jsonb_array_elements(recommended_skills) e
            where coalesce(e ->> 'rationale', '') not like 'Default recommendation for %'
         )
       order by id
       limit 500
    )
    update public.reports r
       set recommended_skills_meta = jsonb_build_object('path', 'legacy_keyword', 'skills', r.recommended_skills),
           recommended_skills = '[]'::jsonb
      from todo
     where r.id = todo.id;
    get diagnostics v_batch = row_count;
    v_total := v_total + v_batch;
    exit when v_batch < 500;
  end loop;

  select count(*) into v_left
    from public.reports
   where recommended_skills_meta is null
     and jsonb_typeof(recommended_skills) = 'array'
     and recommended_skills <> '[]'::jsonb
     and not exists (
       select 1 from jsonb_array_elements(recommended_skills) e
        where coalesce(e ->> 'rationale', '') not like 'Default recommendation for %'
     );
  select count(*) into v_legacy
    from public.reports
   where recommended_skills_meta ->> 'path' = 'legacy_keyword';
  raise notice 'cleared now: %, defaults still shown: %, kept as legacy_keyword in total: %', v_total, v_left, v_legacy;
end $$;
