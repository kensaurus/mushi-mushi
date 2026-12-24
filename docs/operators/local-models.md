# Local models: honest cost rows

What a self-hosted install records when it runs its own models.

## What it does

When `MUSHI_ALLOW_PRIVATE_LLM_BASE_URL` is true and an OpenAI-pool id is renamed
(`MUSHI_OPENAI_MODEL`, `MUSHI_OPENAI_EMBEDDING_MODEL`, `MUSHI_OPENAI_MODEL_MAP`),
the `llm_invocations` row names the model that ran (for example `qwen3:8b`),
with `provider = 'local'`, `execution = 'selfhost'`, `cost_usd = 0` and
`price_source = 'local'`. These rows never count against the monthly AI budget.
A BYOK call and a Claude call are never counted as local.

How: `model-registry-sync` writes your renames into `local_model_aliases` (daily;
invoke it once after you change the settings), and a BEFORE INSERT trigger on
`llm_invocations` rewrites the matching rows (migration `20261209300300`). On the
hosted platform the table is empty.

**Costs > AI stages** in the console shows each AI task's model, place, 30-day
calls, cost and speed. Electricity is not counted.

`model-registry-sync` (04:17 UTC) also keeps capability rows from LiteLLM's MIT
model map: one HTTP fetch and at most 4,000 row upserts a day. No prices, and the
request path never reads it.

## Rollback

`delete from public.local_model_aliases` stops the rewrite at once; dropping the
trigger (the migration's `ROLLBACK`) removes it. Rows already written keep
`provider = 'local'`.

## Shadow runs (removed 2026-12-24)

A worker could run a local model beside the cloud model, only to compare the two.
It never left the early ring and never decided anything, so it was removed. The
tables `ai_infer_jobs` and `ai_shadow_results` and the column
`project_settings.ai_task_policies` stay and are no longer written; the daily
retention sweep still empties the two tables. A `localModels` entry in
`worker.json` is ignored.
