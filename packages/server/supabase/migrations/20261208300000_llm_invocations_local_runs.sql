-- =============================================================================
-- Where a model call really ran (2026-12-06, release 9, local models P0).
--
-- A self-hoster who points OPENAI_BASE_URL at their own model server (Ollama,
-- vLLM, LM Studio) and renames an id (MUSHI_OPENAI_MODEL_MAP gpt-6-luna=qwen3:8b)
-- got rows that named the model they asked for, priced at its rate. From
-- release 9 telemetry.ts records the model that ran and, when it ran on the
-- operator's private server or a local worker, provider 'local' at $0 with
-- price_source 'local' (electricity is not counted; the console says so).
--
--   provider      who served it, when the caller knows better than the model id
--                 ('local' today; NULL on every other row, as before)
--   execution     'cloud' | 'worker' | 'selfhost'; NULL = cloud, as before
--   run_mode      'primary' | 'shadow' | 'fallback'; 'shadow' decided nothing
--   host_id       the local worker that ran it (work_hosts.id)
--   model_digest  the local server's digest of the weights that answered
--
-- Additive: nullable columns only, no backfill, no index (nothing filters on
-- them yet). The edge writes each column only when it is set, so a function
-- deployed before this migration keeps writing rows.
-- ROLLBACK:
--   alter table public.llm_invocations
--     drop column if exists provider, drop column if exists execution,
--     drop column if exists run_mode, drop column if exists host_id,
--     drop column if exists model_digest;
-- =============================================================================

alter table public.llm_invocations
  add column if not exists provider text,
  add column if not exists execution text,
  add column if not exists run_mode text,
  add column if not exists host_id uuid,
  add column if not exists model_digest text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'llm_invocations_execution_check') then
    alter table public.llm_invocations
      add constraint llm_invocations_execution_check
      check (execution is null or execution in ('cloud', 'worker', 'selfhost')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'llm_invocations_run_mode_check') then
    alter table public.llm_invocations
      add constraint llm_invocations_run_mode_check
      check (run_mode is null or run_mode in ('primary', 'shadow', 'fallback')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'llm_invocations_provider_len') then
    alter table public.llm_invocations
      add constraint llm_invocations_provider_len
      check (provider is null or char_length(provider) between 1 and 40) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'llm_invocations_model_digest_len') then
    alter table public.llm_invocations
      add constraint llm_invocations_model_digest_len
      check (model_digest is null or char_length(model_digest) <= 100) not valid;
  end if;
end $$;

comment on column public.llm_invocations.provider is
  'Who served the call when the model id does not say: ''local'' = the caller''s own hardware ($0, electricity not counted). NULL = read the provider from used_model, as before.';
comment on column public.llm_invocations.execution is
  'cloud | worker | selfhost. NULL = cloud (rows before release 9).';
comment on column public.llm_invocations.run_mode is
  'primary | shadow | fallback. shadow = a comparison run whose output decided nothing.';
