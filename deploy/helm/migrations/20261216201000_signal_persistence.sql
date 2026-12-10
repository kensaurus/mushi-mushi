-- =============================================================================
-- Migration: 20261216201000_signal_persistence
-- Purpose:   The Signals tab forgets. A guess leaves the tab 14 days after it
--            arrived (ADR 0075 §7, kept), and nothing added up the rows it left
--            behind: glot.it had 233 and Solo Boss 132 signal rows in 60 days
--            (review r7 S3, 2026-12-10; lead, on the owner's delegation). A weak
--            guess that comes back every few days looked new each time.
--
--   signal_persistence(project_ids, since, limit) groups every machine guess
--   that arrived since `since` (30 days from the API), whatever happened to it
--   after (still listed, left after 14 days, dismissed, cleared by Mushi Mushi's
--   own clean-up, promoted, fixed), and returns per group the hours it arrived
--   in, so the console counts days in the viewer's own time zone.
--
--   A group is what the Signals tab shows as one row (SignalsList groupSignals):
--   the same report group, else the same headline in the same app, plus the same
--   kind here (code audit, a Sentry signal kind, or a rage/dead click).
--
--   How it left, per group, with the buckets signal_trail uses
--   (20261202110000): `expired` = signal_expired_at stamped by
--   mushi.expire_signals (which never changes status, so it is never mistaken
--   for a person's dismissal), `cleared` = Mushi Mushi's own clean-up
--   (closed_via automatic, or closed_reason duplicate / deferred_over_cap),
--   `dismissed` = every other dismissal (a person, one at a time or in bulk, an
--   agent, or an expiry close; rows closed before 2026-12-02 have no closed_via
--   and count here too).
--   One row can be both expired and dismissed (a person dismissed it after it
--   left); arrivals count each row once.
--
--   Counted from created_at: a Sentry issue is one row however often it
--   happens again, so a group's days are the days a new row arrived. A
--   code-audit finding held over the open cap (code_audit_deferred) has no row
--   and no day history, so it is not counted.
--
-- Additive only: one read-only function, service role only. No new column, no
-- backfill, no new index (idx_reports_created covers project_id, created_at).
-- =============================================================================

create or replace function public.signal_persistence(
  p_project_ids uuid[],
  p_since timestamptz,
  p_limit integer default 200
)
returns table (
  project_id uuid,
  project_name text,
  kind text,
  group_key text,
  lead_id uuid,
  headline text,
  hours timestamptz[],
  utc_days bigint,
  arrivals bigint,
  on_list bigint,
  expired bigint,
  dismissed bigint,
  cleared bigint,
  promoted bigint,
  first_at timestamptz,
  last_at timestamptz
)
language sql
stable
security definer
set search_path = 'public', 'pg_catalog'
as $$
  with s as (
    select r.id, r.project_id, r.created_at, r.status, r.closed_via, r.closed_reason,
           r.signal_expired_at, r.signal_promoted_at, r.lane, r.report_group_id,
           case
             when r.source = 'code_audit' then 'code_audit'
             when r.signal_kind is not null then r.signal_kind
             else 'behaviour'
           end as kind,
           -- The Signals tab's headline: the first line of title, else summary, else description.
           nullif(btrim(split_part(coalesce(r.title, r.summary, r.description, ''), E'\n', 1), E' \t\r\f\v'), '') as head
      from public.reports r
     where r.project_id = any (p_project_ids)
       and r.created_at >= p_since
       -- A machine guess (report-signal.ts isMachineGuess), promoted or fixed since or not.
       and (r.source = 'code_audit'
            or r.signal_kind is not null
            or (r.source = 'sentry' and r.description ~* '^(rage|dead) (click|tap)([^a-z]|$)'))
       and (r.custom_metadata->>'source' is null
            or r.custom_metadata->>'source' not in ('admin_test_report', 'mushi-marketing-seed', 'mushi_sample'))
  ),
  k as (
    select s.*,
           case
             when s.report_group_id is not null then 'g:' || s.report_group_id::text
             else 't:' || lower(regexp_replace(coalesce(s.head, 'Untitled'), '\s+', ' ', 'g'))
           end as gkey
      from s
  )
  select k.project_id,
         (select p.name from public.projects p where p.id = k.project_id),
         k.kind,
         k.gkey,
         (array_agg(k.id order by k.created_at desc))[1],
         (array_agg(coalesce(k.head, 'Untitled') order by k.created_at desc))[1],
         array_agg(distinct date_trunc('hour', k.created_at) order by date_trunc('hour', k.created_at)),
         count(distinct (k.created_at at time zone 'UTC')::date),
         count(*),
         count(*) filter (where k.lane = 'signal' and k.status <> 'dismissed' and k.signal_expired_at is null
                            and k.created_at >= now() - interval '14 days'),
         count(*) filter (where k.signal_expired_at is not null),
         -- The same split as signal_trail (20261202110000): Mushi Mushi's clean-up is cleared, every other dismissal (a person, an agent, an expiry close) is dismissed.
         count(*) filter (where k.status = 'dismissed'
                            and not (coalesce(k.closed_via, '') = 'automatic' or coalesce(k.closed_reason, '') in ('duplicate', 'deferred_over_cap'))),
         count(*) filter (where k.status = 'dismissed'
                            and (k.closed_via = 'automatic' or k.closed_reason in ('duplicate', 'deferred_over_cap'))),
         count(*) filter (where k.signal_promoted_at is not null),
         min(k.created_at),
         max(k.created_at)
    from k
   group by k.project_id, k.kind, k.gkey
   order by count(distinct (k.created_at at time zone 'UTC')::date) desc, max(k.created_at) desc
   limit greatest(1, least(coalesce(p_limit, 200), 500));
$$;

comment on function public.signal_persistence(uuid[], timestamptz, integer) is
  'The Signals tab''s "keeps coming back" list (review r7 S3): machine guesses since p_since grouped as the tab groups them, with the hours they arrived and how they left. Rows still leave the tab after 14 days (ADR 0075 §7); this only adds them up.';

revoke all on function public.signal_persistence(uuid[], timestamptz, integer) from public;
revoke all on function public.signal_persistence(uuid[], timestamptz, integer) from anon, authenticated;
grant execute on function public.signal_persistence(uuid[], timestamptz, integer) to service_role;

-- What the Signals tab can say about collection (review r7 S3 ①): "No
-- signals." did not say whether anything was collected. Per app, one row per
-- measure:
--   arrivals:<kind>   machine guesses of that kind since p_since (same kinds and
--                     filters as signal_persistence), with the newest;
--   sentry_rows       every report Sentry filed since p_since, guess or bug
--                     (proof that Sentry intake is running for the app);
--   code_audit_ever   the newest code-audit finding ever filed for the app, as
--                     a report or held over the open cap (code_audit_deferred).
--                     A run that finds nothing leaves no row, so none in 30
--                     days cannot tell "ran, found nothing" from "did not run".
create or replace function public.signal_sources(p_project_ids uuid[], p_since timestamptz)
returns table (project_id uuid, measure text, n bigint, last_at timestamptz)
language sql
stable
security definer
set search_path = 'public', 'pg_catalog'
as $$
  select r.project_id,
         'arrivals:' || case
           when r.source = 'code_audit' then 'code_audit'
           when r.signal_kind is not null then r.signal_kind
           else 'behaviour'
         end,
         count(*),
         max(r.created_at)
    from public.reports r
   where r.project_id = any (p_project_ids)
     and r.created_at >= p_since
     and (r.source = 'code_audit'
          or r.signal_kind is not null
          or (r.source = 'sentry' and r.description ~* '^(rage|dead) (click|tap)([^a-z]|$)'))
     and (r.custom_metadata->>'source' is null
          or r.custom_metadata->>'source' not in ('admin_test_report', 'mushi-marketing-seed', 'mushi_sample'))
   group by 1, 2
  union all
  select r.project_id, 'sentry_rows', count(*), max(r.created_at)
    from public.reports r
   where r.project_id = any (p_project_ids)
     and r.created_at >= p_since
     and r.source = 'sentry'
   group by 1
  union all
  select x.project_id, 'code_audit_ever', count(*), max(x.at)
    from (
      select r.project_id, r.created_at as at
        from public.reports r
       where r.project_id = any (p_project_ids) and r.source = 'code_audit'
      union all
      select d.project_id, d.updated_at
        from public.code_audit_deferred d
       where d.project_id = any (p_project_ids)
    ) x
   group by 1;
$$;

comment on function public.signal_sources(uuid[], timestamptz) is
  'What the Signals tab collects per app (review r7 S3): guesses per kind since p_since, Sentry intake rows, and the newest code-audit finding ever.';

revoke all on function public.signal_sources(uuid[], timestamptz) from public;
revoke all on function public.signal_sources(uuid[], timestamptz) from anon, authenticated;
grant execute on function public.signal_sources(uuid[], timestamptz) to service_role;
