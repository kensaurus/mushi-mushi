-- ============================================================================
-- A thumbs-up is no bug (BL-429; owner, 2026-12-30).
--
-- An app that sends praise as a report ("[feedback-pulse] vote:up · …") had it counted as an open
-- bug, and as "closed without telling the user" once somebody closed it. It now goes to the
-- Signals lane, unless a person promotes it. A thumbs-down stays a bug.
--
-- Same rule as 20261201160000 plus the one line. Mirrored by _shared/report-signal.ts reportLane;
-- report-signal.test.ts keeps them in step. The change rewrites public.reports (22 MB, 3,422 rows
-- on 2026-12-30) under a lock for about a second; it gives up after 5 s of waiting for the lock.
-- ============================================================================

set local lock_timeout = '5s';

alter table public.reports
  alter column lane set expression as (
    case
      when signal_promoted_at is not null then 'bug'
      when status in ('fixing', 'fixed', 'resolved', 'verified', 'reopened') then 'bug'
      when source = 'code_audit' then 'signal'
      when signal_kind is not null then 'signal'
      when source = 'sentry' and description ~* '^(rage|dead) (click|tap)([^a-z]|$)' then 'signal'
      when description ~* '^\[feedback-pulse\] vote: ?up([^a-z]|$)' then 'signal'
      else 'bug'
    end
  );
