-- =============================================================================
-- Signals: people's reports and machine guesses are separate (ADR 0075 §7).
--
-- glot.it, last 30 days: the code audit filed 393 reports and 136 were
-- dismissed (35%), against 1 report from a person. Rage-click guesses from
-- Sentry ("Rage click: 3x on …") sat in the same list with a Fix button.
--
-- A machine guess is a code-audit finding, or a Sentry rage/dead click or tap.
-- It goes to the Signals tab, not Bugs, until a person promotes it. A guess
-- that already had a fix taken on it (fixing, fixed, resolved, verified,
-- reopened) stays a bug, so no open PR disappears from the Bugs list.
--
-- `lane` is computed by Postgres, so the list, the Bugs page's tiles and
-- Home count the same rows with one `lane = 'bug'` filter. Its rule is
-- mirrored by `_shared/report-signal.ts` (reportLane); a unit test keeps the
-- two in step.
--
-- Additive only: three nullable columns, one generated column, one index, one
-- function and one daily job. No row is deleted or rewritten by hand; the job
-- only stamps signal_expired_at on guesses older than 14 days.
-- =============================================================================

alter table public.reports
  add column if not exists signal_promoted_at timestamptz,
  add column if not exists signal_promoted_by uuid,
  add column if not exists signal_expired_at timestamptz;

comment on column public.reports.signal_promoted_at is
  'When a person promoted this machine guess to a bug (POST /v1/admin/reports/:id/promote). Null for everything else.';
comment on column public.reports.signal_expired_at is
  'When an unpromoted machine guess passed 14 days and left the Signals tab. The row is kept.';

alter table public.reports
  add column if not exists lane text generated always as (
    case
      when signal_promoted_at is not null then 'bug'
      when status in ('fixing', 'fixed', 'resolved', 'verified', 'reopened') then 'bug'
      when source = 'code_audit' then 'signal'
      when source = 'sentry' and description ~* '^(rage|dead) (click|tap)([^a-z]|$)' then 'signal'
      else 'bug'
    end
  ) stored;

comment on column public.reports.lane is
  'bug or signal (ADR 0075 §7). Mirrored by _shared/report-signal.ts reportLane.';

create index if not exists reports_project_lane_created_idx
  on public.reports (project_id, lane, created_at desc);

-- Stamp guesses that passed their 14 days. Filter-on-read already hides them;
-- this records when they left. Batched so one run never holds long locks.
create or replace function mushi.expire_signals(p_days integer default 14, p_batch integer default 2000)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.reports
     set signal_expired_at = now()
   where id in (
     select id from public.reports
      where lane = 'signal'
        and signal_expired_at is null
        and status <> 'dismissed'
        and created_at < now() - make_interval(days => greatest(p_days, 14))
      limit p_batch
   );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function mushi.expire_signals(integer, integer) from public;
revoke all on function mushi.expire_signals(integer, integer) from anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-expire-signals';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'mushi-expire-signals';
  PERFORM cron.schedule(
    'mushi-expire-signals',
    '41 4 * * *',
    $cmd$select mushi.expire_signals();$cmd$
  );
END $$;
