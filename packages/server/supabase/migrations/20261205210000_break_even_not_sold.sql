-- =============================================================================
-- break_even_app_inputs.not_sold: an app the owner marks as not sold
--
-- The break-even card gave every app with no price an assumed $8 a month and
-- a paying-customer target, also apps that sell nothing (a free app, a
-- portal). An owner can now mark such an app as not sold: its cost still
-- counts in the team total, and it has no price, no target and no gap
-- (ADR 0098).
--
-- Additive: one column with a default; every existing row reads false.
--
-- Verify after apply:
--   select column_name, data_type, is_nullable, column_default from information_schema.columns
--    where table_schema = 'public' and table_name = 'break_even_app_inputs' and column_name = 'not_sold';
-- =============================================================================

alter table public.break_even_app_inputs
  add column if not exists not_sold boolean not null default false;

comment on column public.break_even_app_inputs.not_sold is
  'The owner marked the app as not sold: its cost counts in the team total; no price, target or gap (ADR 0098).';
