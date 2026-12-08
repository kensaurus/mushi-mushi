-- =============================================================================
-- reports: the experience breakdown (ADR 0131, docs/experience/breakdowns.md)
--
-- WHY: a report said which code threw (category, severity), never how the person's flow broke.
-- The Experience Breakdown Taxonomy names that with 13 codes plus `none`; four models from four
-- vendors applied them with Fleiss kappa 0.82 (docs/experience/validation.md), so they are
-- reliable enough to rank and route on. Writers: Stage 2 (classify-report), the dedup clone and
-- Signals rules (fast-filter), all through _shared/experience-writeback.ts and only while release
-- flag ebt_v1 is on. The reporter's optional "What happened?" choice is stored as reporter_feeling.
--
-- Columns:
--   eb_primary / eb_secondary  one code each (EB_CODES in _shared/experience-breakdown.ts);
--                              plain text with a CHECK, no Postgres enum, so adding a code is
--                              one CHECK swap and never an ALTER TYPE;
--   experience                 the side axes and layer trace (shape: Experience in the same file),
--                              '{}' when there is no breakdown;
--   reporter_feeling           one of REPORTER_FEELINGS, or null.
-- Also fix_reviews.experience (jsonb, null): the fix review's show-only experience findings,
-- written by agent-pr-review and read only by the console's review display.
-- reporter_kind already exists (20261207140000_reports_reporter_kind.sql); nothing here touches it.
-- The (project_id, eb_primary, created_at) index is built CONCURRENTLY in its own file,
-- 20261213300100_reports_experience_breakdown_index.sql.
-- experience-breakdown-migration.test.ts keeps the code lists here equal to the TS lists.
--
-- ADDITIVE: three nullable text columns and one jsonb column with a constant default on reports
-- (no table rewrite on Postgres 11+), three CHECKs, and one nullable jsonb column on fix_reviews.
-- NO backfill: existing rows stay null / '{}'.
--
-- ROLLBACK:
--   alter table public.reports drop constraint if exists reports_eb_primary_check;
--   alter table public.reports drop constraint if exists reports_eb_secondary_check;
--   alter table public.reports drop constraint if exists reports_reporter_feeling_check;
--   alter table public.reports drop column if exists eb_primary;
--   alter table public.reports drop column if exists eb_secondary;
--   alter table public.reports drop column if exists experience;
--   alter table public.reports drop column if exists reporter_feeling;
--   alter table public.fix_reviews drop column if exists experience;
-- Verify after apply:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'reports'
--      and column_name in ('eb_primary', 'eb_secondary', 'experience', 'reporter_feeling');  -- 4 rows
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'fix_reviews' and column_name = 'experience';  -- 1 row
--   select conname from pg_constraint
--    where conname in ('reports_eb_primary_check', 'reports_eb_secondary_check',
--                      'reports_reporter_feeling_check');                                 -- 3 rows
-- =============================================================================

alter table public.reports
  add column if not exists eb_primary text,
  add column if not exists eb_secondary text,
  add column if not exists experience jsonb not null default '{}'::jsonb,
  add column if not exists reporter_feeling text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_eb_primary_check') then
    alter table public.reports
      add constraint reports_eb_primary_check
      check (eb_primary is null or eb_primary in (
        'ack', 'wait', 'con', 'reg', 'dup', 'exp', 'mis', 'dead', 'void', 'lang', 'hab', 'body', 'other', 'none'
      ));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_eb_secondary_check') then
    alter table public.reports
      add constraint reports_eb_secondary_check
      check (eb_secondary is null or (
        eb_secondary in (
          'ack', 'wait', 'con', 'reg', 'dup', 'exp', 'mis', 'dead', 'void', 'lang', 'hab', 'body', 'other', 'none'
        )
        and eb_secondary is distinct from eb_primary
      ));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_reporter_feeling_check') then
    alter table public.reports
      add constraint reports_reporter_feeling_check
      check (reporter_feeling is null or reporter_feeling in (
        'nothing_happened', 'lost_or_reverted', 'not_expected', 'stuck_after_error',
        'dont_know_what_to_do', 'changed_on_its_own', 'numbers_dont_add_up'
      ));
  end if;
end $$;

comment on column public.reports.eb_primary is
  'How the person''s experience broke (ADR 0131): one of the EBT codes in '
  '_shared/experience-breakdown.ts, or NULL when not classified. People see the plain label, never the code.';
comment on column public.reports.eb_secondary is
  'A second EBT code when two apply (never equal to eb_primary), or NULL.';
comment on column public.reports.experience is
  'The breakdown''s side axes and layer trace (Experience in _shared/experience-breakdown.ts): '
  'version, source (stage2, signal_rule, reporter, person), intent, journey_stage, reversibility, '
  'harmed, relation, confidence, evidence, layer_trace. ''{}'' when there is no breakdown.';
comment on column public.reports.reporter_feeling is
  'The reporter''s optional "What happened?" choice (REPORTER_FEELINGS), strong evidence for Stage 2, never a classification on its own.';

-- The fix review's show-only experience findings (ADR 0131); written by agent-pr-review, read only
-- by the console's review display.
alter table public.fix_reviews
  add column if not exists experience jsonb;

comment on column public.fix_reviews.experience is
  'The fix review''s show-only experience findings (ADR 0131). Written by agent-pr-review, read only by the console''s review display.';
