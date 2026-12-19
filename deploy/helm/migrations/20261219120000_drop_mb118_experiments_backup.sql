-- 20261214100000_drop_experiments kept the dropped experiment rows in
-- mushi.mb118_experiments_backup "for one release, then that table is dropped".
-- Three releases have shipped since (#1579, #1581, #1582); this is that drop.
-- 10 rows, 16 kB on production (2026-12-19). Rollback for the experiments
-- themselves is no longer offered once this runs.
drop table if exists mushi.mb118_experiments_backup;
