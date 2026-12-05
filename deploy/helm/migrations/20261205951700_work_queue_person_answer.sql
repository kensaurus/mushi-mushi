-- =============================================================================
-- 20261205951700_work_queue_person_answer
--
-- "Ask for changes" on a fix with an open pull request (2026-12-05). The
-- console closes that PR and starts the fix again with what the person wants
-- changed. On Mushi cloud the text rides fix_dispatch_jobs.dispatch_metadata
-- .person_answer (no schema change). On a person's own worker lane it rides
-- the queue row until a daemon claims it:
--
--   work_queue.person_answer  {text, at, by, kind: 'changes', replaces}; the
--                             claim route reads it before it deletes the row
--                             and hands it to the daemon with the report.
--   work_claims.person_answer the same text on the claim, so a machine failure
--                             or an expired lease puts the report back in the
--                             queue WITH it (autoRequeue).
--   work_hosts.takes          + 'person_answer': the daemon (CLI) puts the
--                             text in the agent's prompt. The console refuses
--                             to queue a redo on a lane whose machine does
--                             not say so, so an older CLI never drops it.
--
-- ADDITIVE: two nullable columns and one more allowed value. Apply before the
-- code that writes work_queue.person_answer; the claim route falls back to
-- the old column list when it is missing (42703).
--
-- Rollback: ALTER TABLE public.work_queue DROP COLUMN person_answer;
-- ALTER TABLE public.work_claims DROP COLUMN person_answer; and the
-- previous work_hosts_takes_check (20261204710000) once no host sends the take.
--
-- Verify after apply:
--   select column_name from information_schema.columns where table_schema = 'public'
--      and table_name in ('work_queue', 'work_claims') and column_name = 'person_answer';  -- 2 rows
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'work_hosts_takes_check'; -- 7 values, has person_answer
-- =============================================================================

ALTER TABLE public.work_queue
  ADD COLUMN IF NOT EXISTS person_answer jsonb;
COMMENT ON COLUMN public.work_queue.person_answer IS
  'Ask for changes (2026-12-05): what a person wrote in the console for this fix ({text, at, by, kind, replaces}). The claim hands it to the daemon; only a host that takes person_answer is given such a row.';

ALTER TABLE public.work_claims
  ADD COLUMN IF NOT EXISTS person_answer jsonb;
COMMENT ON COLUMN public.work_claims.person_answer IS
  'Ask for changes (2026-12-05): the queue row''s person_answer, kept on the claim so an automatic requeue (machine failure, expired lease) carries it back.';

ALTER TABLE public.work_hosts DROP CONSTRAINT IF EXISTS work_hosts_takes_check;
ALTER TABLE public.work_hosts
  ADD CONSTRAINT work_hosts_takes_check
    CHECK (takes <@ ARRAY['fresh_eyes', 'fresh_eyes_persona', 'screens_capture', 'screens_web', 'fix_together', 'screens_branch', 'person_answer']::text[]);
