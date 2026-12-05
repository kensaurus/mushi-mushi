-- Ops alert rules: one incident = one Slack message (ADR 0120, 2026-12-05).
--
-- A 14-day audit of the Ops hub found 1,101 Slack posts and 0 acknowledgements:
--   - one failing service on one host made 248 posts (down, then "running again",
--     every 30 minutes for 2.5 days), each down a new top-level message;
--   - 676 release posts (48 a day), each its own message;
--   - 9 failed deploys stayed red after the next deploy went green;
--   - low-impact warnings (a first Sentry event, a daily spend note) posted
--     one by one.
--
-- ops_events (the root of an incident carries its live state, so the one
-- Slack message can be edited to show it):
--   repeat_count   events folded into this root (repeats and reopens)
--   reopen_count   times it came back after a resolve, inside the reopen window
--   last_seen_at   the newest event folded into it
--   resolved_at    when its latest resolve arrived (null while open)
--   escalated_at   when the escalation reply went out (once per incident)
--   held_for       why it was not posted on its own: 'digest' / 'quiet' (wait
--                  for the digest) or 'folded' (it edited its root instead)
--   digest_sent_at when a held event went out in a digest
--
-- ops_slack_settings (per workspace, set in the console under Ops → Slack):
--   release_mode       'daily' = one message per app per day, edited as
--                      releases land; 'each' = one message per release
--   warn_delivery      'digest' = warnings and info alerts wait for the daily
--                      digest; 'post' = post them at once
--   digest_hour        hour of day (in timezone) the digest goes out
--   timezone           IANA zone for the digest hour, quiet hours and "today"
--   quiet_start_hour / quiet_end_hour   non-urgent alerts wait while inside
--   escalate_after_min urgent, unacknowledged, still-open incidents get one
--                      escalation reply after this many minutes; null = off
--   escalate_to        a Slack user id (U…) to mention, or 'channel' / 'here'
--   reopen_window_min  a failure this soon after its resolve reopens the same
--                      message instead of posting a new one
--   last_digest_at     when the daily digest last went out
--   last_weekly_digest_at  when the weekly screen-review digest last went out
--                      (findings from automated checks below the high floor
--                      post no card; they are summed up here on Mondays)
--
-- Additive: the code selects `*` and treats a missing column as "rules off",
-- so it runs before and after this migration. Existing workspaces get the old
-- values (each / post / 0); new ones daily / digest / 360.
--
-- The sweep (escalations, the daily digest and the quiet-hours flush) runs
-- every 5 minutes: POST api-loop/v1/internal/ops/sweep.
--
-- Verify:
--   select column_name from information_schema.columns where table_name = 'ops_events'
--     and column_name in ('repeat_count','reopen_count','last_seen_at','resolved_at','escalated_at','held_for','digest_sent_at');  -- 7
--   select column_name from information_schema.columns where table_name = 'ops_slack_settings'
--     and column_name in ('release_mode','warn_delivery','digest_hour','timezone','quiet_start_hour','quiet_end_hour',
--                         'escalate_after_min','escalate_to','reopen_window_min','last_digest_at','last_weekly_digest_at');  -- 11
--   select release_mode, warn_delivery, reopen_window_min, count(*) from ops_slack_settings group by 1,2,3;
--     -- right after the apply: every row each / post / 0
--   select jobname, schedule from cron.job where jobname = 'mushi-ops-sweep';

ALTER TABLE public.ops_events
  ADD COLUMN IF NOT EXISTS repeat_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS held_for text,
  ADD COLUMN IF NOT EXISTS digest_sent_at timestamptz;

ALTER TABLE public.ops_events DROP CONSTRAINT IF EXISTS ops_events_held_for_check;
ALTER TABLE public.ops_events ADD CONSTRAINT ops_events_held_for_check
  CHECK (held_for IS NULL OR held_for IN ('digest', 'quiet', 'folded'));

-- The sweep's two reads: open urgent roots to escalate, held events to send.
CREATE INDEX IF NOT EXISTS ops_events_escalation_candidates
  ON public.ops_events (organization_id, occurred_at)
  WHERE parent_id IS NULL AND category = 'alerts' AND severity = 'urgent'
    AND acked_at IS NULL AND resolved_at IS NULL AND escalated_at IS NULL;
CREATE INDEX IF NOT EXISTS ops_events_held_unsent
  ON public.ops_events (organization_id, occurred_at)
  WHERE held_for IN ('digest', 'quiet') AND digest_sent_at IS NULL;

ALTER TABLE public.ops_slack_settings
  ADD COLUMN IF NOT EXISTS release_mode text NOT NULL DEFAULT 'each',
  ADD COLUMN IF NOT EXISTS warn_delivery text NOT NULL DEFAULT 'post',
  ADD COLUMN IF NOT EXISTS digest_hour smallint NOT NULL DEFAULT 9,
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'UTC',
  ADD COLUMN IF NOT EXISTS quiet_start_hour smallint,
  ADD COLUMN IF NOT EXISTS quiet_end_hour smallint,
  ADD COLUMN IF NOT EXISTS escalate_after_min integer,
  ADD COLUMN IF NOT EXISTS escalate_to text,
  ADD COLUMN IF NOT EXISTS reopen_window_min integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_digest_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_weekly_digest_at timestamptz;

-- Upgrade (public OSS rule, 2026-12-05): workspaces that exist now keep their old Slack
-- behaviour: each release its own message, warnings posted at once, no reopen window (the ADD
-- COLUMN values above fill them). Workspaces connected from now on get the new defaults below.
-- An owner changes either under Ops > Slack. Repeats of one open incident edit its one message
-- for everyone (ADR 0120's core rule).
ALTER TABLE public.ops_slack_settings
  ALTER COLUMN release_mode SET DEFAULT 'daily',
  ALTER COLUMN warn_delivery SET DEFAULT 'digest',
  ALTER COLUMN reopen_window_min SET DEFAULT 360;

ALTER TABLE public.ops_slack_settings DROP CONSTRAINT IF EXISTS ops_slack_settings_rules_check;
ALTER TABLE public.ops_slack_settings ADD CONSTRAINT ops_slack_settings_rules_check CHECK (
  release_mode IN ('daily', 'each')
  AND warn_delivery IN ('digest', 'post')
  AND digest_hour BETWEEN 0 AND 23
  AND char_length(timezone) BETWEEN 1 AND 64
  AND (quiet_start_hour IS NULL OR quiet_start_hour BETWEEN 0 AND 23)
  AND (quiet_end_hour IS NULL OR quiet_end_hour BETWEEN 0 AND 23)
  AND (escalate_after_min IS NULL OR escalate_after_min BETWEEN 5 AND 1440)
  AND (escalate_to IS NULL OR escalate_to ~ '^(U[A-Z0-9]{2,20}|W[A-Z0-9]{2,20}|channel|here)$')
  AND reopen_window_min BETWEEN 0 AND 10080
);

COMMENT ON COLUMN public.ops_events.held_for IS
  'Why the event was not posted on its own: digest / quiet (waits for the digest) or folded (it edited its incident''s message). ADR 0120.';
COMMENT ON COLUMN public.ops_slack_settings.escalate_after_min IS
  'Urgent, unacknowledged, still-open incidents get one escalation reply after this many minutes; null = off. ADR 0120.';

-- Every 5 minutes: escalations, the daily digest, the quiet-hours flush.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    RAISE NOTICE 'pg_cron not installed; skipping mushi-ops-sweep schedule';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'mushi-ops-sweep';
  PERFORM cron.schedule(
    'mushi-ops-sweep',
    '*/5 * * * *',
    $cmd$select mushi.cron_http_post('api-loop/v1/internal/ops/sweep', jsonb_build_object('trigger', 'cron'));$cmd$
  );
END $$;

NOTIFY pgrst, 'reload schema';
