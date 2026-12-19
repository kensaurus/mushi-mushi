-- The daily recipe-collector (03:35 UTC) and radar-scan (04:05 UTC) runs take
-- about 6 minutes; their cron call waited 60 s, so cron_runs recorded every run
-- as degraded ("timed out or got no response") although the functions finished
-- and wrote their rows (2026-12-19: recipe-collector 8 of 8 "failed" in 7 days,
-- last rows written at 03:41). The call now waits 400 s, the hosted edge
-- function wall-clock limit, so a run that really fails is the only one marked.
select cron.alter_job(
  jobid,
  command := $$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron'), 400000);$$
)
from cron.job where jobname = 'mushi-recipe-collector-daily';

select cron.alter_job(
  jobid,
  command := $$select mushi.cron_http_post('radar-scan', jsonb_build_object('trigger', 'cron'), 400000);$$
)
from cron.job where jobname = 'mushi-radar-scan-daily';
