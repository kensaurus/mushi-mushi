-- 20261217150000_skill_pipeline_readonly_steps
--
-- Read-only audit steps in skill pipelines (ADR 0140 role router, plan role). A step whose skill
-- only reads (audit-*, plan-*, or started as read-only) runs as a read-only Cursor agent: no pull
-- request, no push. The pool account a person chose pays (or the app's next account), the router
-- picks the model, and the agent's answer is kept on the step. Additive.
--
--   skill_pipeline_runs.cursor_key_id         the byok_keys account chosen to pay; null = the app's
--                                             next account (cursorKeyForNewWork).
--   skill_pipeline_step_runs.read_only        the step runs read-only (set when the run starts).
--   skill_pipeline_step_runs.model            the routed model spec the agent ran.
--   skill_pipeline_step_runs.cursor_key_id    the account that paid for the step.
--   skill_pipeline_step_runs.router_decision_id  the model_router_decisions row of the pick.
--   skill_pipeline_step_runs.agent_run_id     the Cursor run id (agent_ref holds the agent id).
--   skill_pipeline_step_runs.output           the agent's final answer (its findings), 60,000 chars max.
--
-- Service role only, as before (both tables keep their RLS). Rollback: drop the added columns.
set lock_timeout = '3s';

alter table public.skill_pipeline_runs
  add column if not exists cursor_key_id uuid references public.byok_keys(id) on delete set null;

alter table public.skill_pipeline_step_runs
  add column if not exists read_only boolean not null default false,
  add column if not exists model text,
  add column if not exists cursor_key_id uuid references public.byok_keys(id) on delete set null,
  add column if not exists router_decision_id uuid references public.model_router_decisions(id) on delete set null,
  add column if not exists agent_run_id text,
  add column if not exists output text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'skill_pipeline_step_runs_output_len') then
    alter table public.skill_pipeline_step_runs
      add constraint skill_pipeline_step_runs_output_len check (output is null or char_length(output) <= 60000);
  end if;
end $$;

-- The poller's scan: running read-only steps.
create index if not exists skill_pipeline_step_runs_readonly_running_idx
  on public.skill_pipeline_step_runs (updated_at)
  where read_only and status in ('pending', 'running');
