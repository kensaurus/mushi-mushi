-- =============================================================================
-- fix_reviews round columns (2026-12-09, P2-14; ADR 0030 amendment "Re-reviews
-- read what changed").
--
-- PR review is Mushi Mushi's AI cost centre (ADR 0133: about $25 in 30 days,
-- against $0.56 for classification). The worker now reuses a review of the
-- same head, carries a verdict over a base-branch merge, reads only the
-- commits since the reviewed head, and stops automatic reviews of one pull
-- request after 3 until a person asks. These columns hold what that needs:
--
--   auto_rounds          completed automatic model reviews of this pull request
--                        (a person's re-run does not count);
--   person_requested     the queued run was asked for by a person (Re-run
--                        review, Ask for changes): the round cap does not stop it;
--   fresh_requested      a person asked for a new full review of a head the
--                        stored review already read ("Review it again anyway");
--   total_input_tokens,  every model run's tokens and cost for this pull request,
--   total_output_tokens, added up (input_tokens / output_tokens / cost_usd keep
--   total_cost_usd       the latest run only), for the Judge and promise-health
--                        cost views.
--
-- ADDITIVE, defaults only, no backfill: existing rows start at 0 rounds, so each
-- open pull request gets up to 3 more automatic reviews. The edge code reads and
-- writes these columns apart from the merge gate's columns and works without
-- them (no cap, no reuse, no totals), so apply before or after the deploy.
-- ROLLBACK:
--   alter table public.fix_reviews
--     drop column if exists auto_rounds, drop column if exists person_requested,
--     drop column if exists fresh_requested, drop column if exists total_input_tokens,
--     drop column if exists total_output_tokens, drop column if exists total_cost_usd;
-- =============================================================================

alter table public.fix_reviews
  add column if not exists auto_rounds integer not null default 0,
  add column if not exists person_requested boolean not null default false,
  add column if not exists fresh_requested boolean not null default false,
  add column if not exists total_input_tokens bigint not null default 0,
  add column if not exists total_output_tokens bigint not null default 0,
  add column if not exists total_cost_usd numeric(12, 4) not null default 0;

alter table public.fix_reviews
  drop constraint if exists fix_reviews_auto_rounds_nonneg;
alter table public.fix_reviews
  add constraint fix_reviews_auto_rounds_nonneg check (auto_rounds >= 0);

comment on column public.fix_reviews.auto_rounds is
  'Completed automatic model reviews of this pull request (P2-14). At 3 an automatic run is skipped (skip_reason round_cap) until a person asks.';
comment on column public.fix_reviews.person_requested is
  'The queued run was asked for by a person (Re-run review, Ask for changes): the automatic round cap does not stop it. Cleared when a run answers it.';
comment on column public.fix_reviews.fresh_requested is
  'A person asked for a new full review even though the stored review already read this head. Cleared when a run answers it.';
comment on column public.fix_reviews.total_input_tokens is
  'Input tokens of every model run of this review, added up (input_tokens is the latest run only).';
comment on column public.fix_reviews.total_output_tokens is
  'Output tokens of every model run of this review, added up (output_tokens is the latest run only).';
comment on column public.fix_reviews.total_cost_usd is
  'Cost in USD of every model run of this review, added up (cost_usd is the latest run only).';
