-- =============================================================================
-- Side-by-side screen judgments (ADR 0122 decision 7, release flag
-- pairwise_screen_hold)
--
-- A branch capture's head page row keeps the judge's side-by-side look at the
-- base and head screens of that page: 3 rounds with the order swapped, as
-- {"votes": ["base"|"head"|"tie", ...], "model": "...", "at": "...",
--  "failed": "why, when it could not be asked"}.
-- The run belongs to one head commit, so the votes are tied to that commit.
-- Written by the ci-sync sweep (screen-pairwise-db.ts) only for apps with the
-- flag on, and only for pages whose confirmed score fell past the hold line.
--
-- Additive and nullable: the code reads the pair without this column when it
-- is missing (42703), and nothing changes for an app with the flag off.
-- Down: alter table public.ux_surfaces drop column if exists pairwise;
-- =============================================================================

alter table public.ux_surfaces add column if not exists pairwise jsonb;

comment on column public.ux_surfaces.pairwise is
  'ADR 0122: side-by-side judgments of base vs head for this branch-capture page (head row only); null = none asked.';
