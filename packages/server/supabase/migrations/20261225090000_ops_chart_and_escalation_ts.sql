-- 20261225090000_ops_chart_and_escalation_ts
--
-- Three optional columns on ops_events (ADR 0120, amended 2026-12-24):
--   chart          the small chart a sender adds to a report (POST /v1/ops/events
--                  `chart`), drawn by Slack itself;
--   fact_table     the small table a sender adds to a report (`table` there);
--   escalation_ts  the Slack ts of the incident's escalation reply, so the reply
--                  is brought up to date when the incident closes.
--
-- Additive and idempotent. The code runs before it: an event is then stored
-- without its chart and table, and an escalation reply stays as it was posted.
-- Verify:
--   select column_name from information_schema.columns
--    where table_name = 'ops_events' and column_name in ('chart','fact_table','escalation_ts');  -- 3
-- Rollback: alter table public.ops_events drop column chart, drop column fact_table, drop column escalation_ts;

ALTER TABLE public.ops_events
  ADD COLUMN IF NOT EXISTS chart jsonb,
  ADD COLUMN IF NOT EXISTS fact_table jsonb,
  ADD COLUMN IF NOT EXISTS escalation_ts text;

COMMENT ON COLUMN public.ops_events.chart IS
  'Optional report chart: {type, title, unit?, labels[], series[{name, values[]}]}. Validated by POST /v1/ops/events; drawn as a Slack chart block. ADR 0120.';
COMMENT ON COLUMN public.ops_events.fact_table IS
  'Optional report table: {columns[], rows[][]}, the first column names the row. Validated by POST /v1/ops/events as `table`. ADR 0120.';
COMMENT ON COLUMN public.ops_events.escalation_ts IS
  'Slack ts of the escalation reply under this incident; edited when the incident resolves or is acknowledged. ADR 0120.';
