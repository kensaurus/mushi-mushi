-- Ask Mushi's help fills itself after a release (owner, 2026-12-31).
-- Until now only a button on the Health page did, and the live help stood three months behind.
-- Once a day the function compares its own texts with the live ones and does nothing when they match.
select cron.schedule(
  'mushi-console-help-refill',
  '26 19 * * *',
  $$select mushi.edge_function_post('console-knowledge-build', '{"trigger":"cron"}'::jsonb);$$
);
