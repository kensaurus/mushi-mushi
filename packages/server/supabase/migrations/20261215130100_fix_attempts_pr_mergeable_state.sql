-- =============================================================================
-- Migration: 20261215130100_fix_attempts_pr_mergeable_state
-- Purpose:   Keep whether a fix's pull request conflicts with its base branch.
--
-- Owner's live walk 2026-12-09 (F4): the bug page showed "CI passed" for a pull request GitHub
-- marked CONFLICTING with its base, and nothing on the page said so. ci-sync already reads the
-- pull request on every sweep (fetchPullRequest returns mergeable_state and the base ref); it now
-- writes them here, best effort and apart from the CI columns, so a database without these
-- columns keeps its CI backfill. The console shows "Conflicts with <base>" when the state is
-- 'dirty' (GitHub's word for a merge conflict). GitHub computes the state lazily: 'unknown' and
-- null are never written.
--
-- Additive and nullable; no backfill (the next ci-sync sweep fills open PRs).
-- Rollback: alter table public.fix_attempts drop column if exists pr_mergeable_state, drop column if exists pr_base_ref;
-- =============================================================================

alter table public.fix_attempts
  add column if not exists pr_mergeable_state text,
  add column if not exists pr_base_ref text;

comment on column public.fix_attempts.pr_mergeable_state is
  'GitHub mergeable_state of the open PR as ci-sync last read it (dirty = conflicts with the base). Null until read.';
comment on column public.fix_attempts.pr_base_ref is
  'The PR base branch as ci-sync last read it, for "Conflicts with <base>".';
