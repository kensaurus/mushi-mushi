# Local models: honest cost rows and shadow runs (release 9, P0)

Scope: what release 9 ships for local and open models, how to turn it on, how
to upgrade safely, and how to roll it back. The decisions are in the ADR draft
"Local and cloud models per task" (decided 2026-12-06 by the lead under owner
delegation).

## What ships

1. **Truthful cost rows for self-hosters** (migration `20261209300300`). When `MUSHI_ALLOW_PRIVATE_LLM_BASE_URL`
   is true and an OpenAI-pool id is renamed (`MUSHI_OPENAI_MODEL`,
   `MUSHI_OPENAI_EMBEDDING_MODEL`, `MUSHI_OPENAI_MODEL_MAP`), the
   `llm_invocations` row names the model that ran (for example `qwen3:8b`),
   with `provider = 'local'`, `execution = 'selfhost'`, `cost_usd = 0` and
   `price_source = 'local'`. These rows never count against the monthly AI
   budget. Before release 9 the row named the model that was asked for and,
   where a price book existed, was priced at its rate. A BYOK call and a Claude
   call are never counted as local. How: `model-registry-sync` writes your
   renames into `local_model_aliases` (daily; invoke it once after you change
   the settings), and a BEFORE INSERT trigger on `llm_invocations` rewrites the
   matching rows. It lives in the database because the `api` function sits at
   its upload budget; on the hosted platform the table is empty.
2. **Shadow runs on the app's own worker** (release flag `local_model_shadow`,
   ring 0, and a per-app policy). After the cloud model decides a quick check
   or a classification, Mushi queues the same prompt; a worker with
   `localModels` in `worker.json` and a lane for that app answers it with its
   local model. The answer is compared on category and severity, stored in
   `ai_shadow_results` for 90 days, and recorded as a $0 local shadow call. It
   decides nothing. Security sources and critical or high reports are never
   sent.
3. **Costs > AI stages** in the console: each AI task's model, place, 30-day
   calls, cost and speed, and local agreement as "k of n" with its Beta(1,3)
   p10 lower bound. Owners and admins choose which of the four small tasks a
   local model shadows (audited before it is saved).
4. **A daily model registry** (`model-registry-sync`, 04:17 UTC): capability
   rows from LiteLLM's MIT model map. No prices. The request path never reads
   it.

## Turning it on for one app

1. The app must be in ring 0 (its owner chose "Get Mushi changes first").
2. On the worker machine, run a model server and add to `worker.json`:
   `"localModels": { "baseUrl": "http://127.0.0.1:11434/v1", "models": ["qwen3:8b"] }`.
   Restart the worker. Its card then reports the `local_infer` take.
3. On **Costs > AI stages**, set the quick check to "Also a local model,
   compared only" with the tag `qwen3:8b`, and save.
4. New reports queue shadow runs. The table fills as the worker answers.

## Upgrade order

1. Apply the migrations (all additive):
   - `20261209300000_llm_invocations_local_runs.sql`: nullable columns on
     `llm_invocations`; constraints are `NOT VALID`, so no table scan.
   - `20261209300100_local_model_shadow.sql`: `project_settings.ai_task_policies`
     (default `{}`), `ai_infer_jobs`, `ai_shadow_results`, `model_registry`,
     `ai_stage_summary()`.
   - `20261209300200_model_registry_sync_cron.sql`: the daily schedule.
   - `20261209300300_local_model_aliases.sql`: `local_model_aliases` and the
     `llm_invocations` trigger (one indexed miss per insert on an empty table).
2. Deploy the edge functions in the usual order (`api-more` before `api`). The
   new columns are written only when set, so a function deployed before the
   migration keeps writing rows.
3. Publish the CLI (`@mushi-mushi/cli` minor). An older CLI never reports the
   `local_infer` take, so it is never offered shadow runs.

## Rollback

- **Fastest:** set the `local_model_shadow` release flag to `off` (a
  `release_flags` row, no deploy). Nothing is queued and no worker is offered a
  shadow run. The stage table still reads.
- **Per app:** clear its policies on Costs > AI stages (or set
  `project_settings.ai_task_policies = '{}'`).
- **Cost rows:** `delete from public.local_model_aliases` stops the rewrite at
  once; dropping the trigger (the migration's ROLLBACK) removes it. Rows
  already written keep `provider = 'local'`.
- **Schema:** every migration file lists its `ROLLBACK` statements. Drop the
  function and the three new tables, then the column, then unschedule
  `mushi-model-registry-sync`.

## Load

- One extra read per report (the release ring), and one more only for apps in
  ring 0; at most 50 queued shadow jobs per app; jobs older than a day are
  dropped.
- Shadow jobs are handed out inside the worker's existing claim, so there is
  no new polling.
- The registry is one HTTP fetch and at most 4,000 row upserts a day.
