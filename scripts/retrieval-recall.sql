-- How often is a file that the fix really changed among the five the diagnosis was given?
--
-- Run it before and after each change to the search (_shared/rag.ts), on the same end date and with nothing
-- indexed in between: in the Supabase SQL editor or with psql. It only reads, and it asks no model.
--
-- It counts shipped fixes, a sample per app, and compares two ways to fill the five places:
--   by_likeness  the five files most like the report, nothing else
--   now          the rule in rag.ts: up to three files the report names, then the most alike, at most one of
--                them a test or a doc while source is left
-- `agent` is who made the fix, and 'all' the sum. Read Mushi's own fixers (cursor_cloud) apart: they were given
-- some of the same files, so they partly agree with themselves. A fix without a list of changed files is not
-- counted, and most of theirs have none, so the sum says little about them.
--
-- What it cannot tell:
--   - It repeats the rule in SQL. Change rag.ts and this file together, or `now` is the old rule.
--   - It uses the stored vector of the report, which is made from more text than the live search asks with.
--   - The index is the one of today, not of the day of the report. So compare two runs, not a run with an old number.

with params as (
  select
    timestamptz '2027-01-01 00:00+00' as until,  -- set it to today, and keep it for both runs
    interval '120 days' as back,
    50 as per_app                                -- so that no app decides the result alone
),
shipped as materialized (
  select f.id as fix, f.project_id as app, coalesce(f.agent, 'unknown') as agent,
         l2_normalize(subvector(e.embedding, 1, 768))::halfvec(768) as v,
         coalesce(r.summary, '') || E'\n' || coalesce(r.description, '') || E'\n'
           || coalesce(case when r.component is distinct from r.stage2_analysis->>'component' then r.component end, '') as words,
         array(select x from unnest(f.files_changed) x
                where x ~ '\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs)$'
                  and x !~* '(\.|/)(test|spec|stories)\.|(^|/)(__tests__|tests?|e2e|docs?|scripts|fixtures|\.github)/|\.config\.|\.d\.ts$') as source_files,
         array(select x from unnest(f.files_changed) x
                where x ~* '(^|/)(__tests__|__mocks__|tests?|e2e|specs?|docs?)/|\.(test|spec|stories)\.[cm]?[jt]sx?$') as test_files
    from fix_attempts f
    cross join params
    join reports r on r.id = f.report_id
    join report_embeddings e on e.report_id = r.id and e.model = 'text-embedding-3-small'
   where f.shipped_at > params.until - params.back and f.shipped_at <= params.until
),
-- The right files: the source the fix changed, or its tests and docs when it changed nothing else.
bugs as materialized (
  select fix, app, agent, v, words,
         case when cardinality(source_files) > 0 then source_files else test_files end as right_files,
         cardinality(source_files) = 0 as tests_only
    from (select s.*, row_number() over (partition by app, cardinality(source_files) > 0 order by md5(fix::text)) as n from shipped s) z
    cross join params
   where n <= params.per_app and (cardinality(source_files) > 0 or cardinality(test_files) > 0)
),
alike as materialized (
  select b.fix, h.*
    from bugs b
    cross join lateral (
      select file_path, row_number() over (order by d) as place,
             file_path ~* '(^|/)(__tests__|__mocks__|tests?|e2e|specs?|docs?)/|\.(test|spec|stories)\.[cm]?[jt]sx?$' as is_test
        from (select file_path, embedding_768 <=> b.v as d
                from project_codebase_files
               where project_id = b.app and tombstoned_at is null
               order by 2 limit 50) near
    ) h
),
alike_one_test as materialized (
  select fix, file_path, row_number() over (partition by fix order by (is_test and nth > 1), place) as place
    from (select *, row_number() over (partition by fix, is_test order by place) as nth from alike) a
),
words_named as materialized (
  select distinct b.fix, b.app, regexp_replace(m[1], '^(\.{1,2}/)+', '') as name
    from bugs b,
         regexp_matches(regexp_replace(words, 'https?://\S+', ' ', 'gi'),
           '(?:^|[\s`''"(\[<:=])((?:[\w@.-]+/)*[\w@-][\w@.-]*\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|go|rs))(?=$|[\s`''")\]>:,;.!?#])', 'g') m
),
files as materialized (
  select distinct project_id as app, file_path from project_codebase_files where tombstoned_at is null
),
-- A named file counts when its path is exact, or when only one file ends that way.
named as materialized (
  select fix, file_path, row_number() over (partition by fix order by length(name) desc, file_path) as place
    from (select distinct on (fix, file_path) fix, file_path, name
            from (select w.fix, file_path, name, file_path = name as exact, count(*) over (partition by w.fix, name) as hits
                    from words_named w
                    join files on files.app = w.app and (file_path = name or right(file_path, length(name) + 1) = '/' || name)) y
           where exact or hits = 1
           order by 1, 2, length(name) desc) z
),
given as materialized (
  select fix, file_path, row_number() over (partition by fix order by later, place) as place
    from (select fix, file_path, 0 as later, place from named where place <= 3
          union all
          select fix, file_path, 1, place from alike_one_test a
           where not exists (select 1 from named n where n.fix = a.fix and n.place <= 3 and n.file_path = a.file_path)) u
),
result as (
  select tests_only, agent,
         exists (select 1 from alike a where a.fix = b.fix and place <= 5 and file_path = any(right_files)) as by_likeness,
         exists (select 1 from given g where g.fix = b.fix and place <= 5 and file_path = any(right_files)) as now
    from bugs b
)
select tests_only, coalesce(agent, 'all') as agent, count(*) as bugs,
       count(*) filter (where by_likeness) as by_likeness,
       count(*) filter (where now) as now
  from result
 group by grouping sets ((tests_only, agent), (tests_only))
 order by tests_only, grouping(agent) desc, bugs desc;
