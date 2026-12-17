-- The Cursor meter's shares per run (ADR 0140 amendment, 2026-12-17).
--
-- model_router_decisions
--   measure_note        why measured_pct is not a price: 'end_unknown' (nobody stored the run's end),
--                       'shared_window' (it ran beside such a run, which took part of its share).
--                       The router's costs leave noted runs out.
--   measured_pct_before the value before a repair, so a repair can be undone.
-- fix_change_requests, fix_review_followups
--   measured_pct        the run's share of its account's meter rise, as routed runs have.
--
-- Additive; the functions run without these columns. Changes no row.
alter table public.model_router_decisions
  add column if not exists measure_note text check (measure_note is null or measure_note in ('end_unknown', 'shared_window')),
  add column if not exists measured_pct_before numeric;
alter table public.fix_change_requests add column if not exists measured_pct numeric;
alter table public.fix_review_followups add column if not exists measured_pct numeric;

comment on column public.model_router_decisions.measure_note is 'Why measured_pct is not a price; null when it is one. ADR 0140.';
comment on column public.model_router_decisions.measured_pct_before is 'measured_pct before a repair; null when it was never repaired.';
