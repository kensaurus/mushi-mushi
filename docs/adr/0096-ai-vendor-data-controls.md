# 0096. AI vendor data controls: no-training routes, opt-in zero retention, scrubbed traces, and the assistant on the project's own key

Status: Accepted 2026-12-02 by team-lead (Claude), from the AI-vendor review
of 2026-12-02 (items C1–C9). The owner's own steps (vendor emails, DPA forms,
SOC 2 requests, Langfuse region and retention settings) are tracked apart and
are not part of this record.
Date: 2026-12-02

Related: ADR [0039](0039-better-models-make-mushi-better.md) (facts are code,
judgement is the model's). Code: `_shared/openrouter-privacy.ts`, `_shared/known-issues.ts`
(`knownIssueQuery`), `fix-worker/index.ts` (web augment),
`_shared/route-request-params.ts` (`runWithOpenRouterPrivacy`,
`runWithKeyPrivacy`, the 404 rewrite), `_shared/llm-failover.ts`
(`withPlatformRoute`, `withAnthropicOrOpenAi` `opts.platform`),
`_shared/byok.ts` (`projectOpenRouterPrivacy`), `_shared/embeddings.ts`,
`_shared/openai-compat.ts` (`store: false`), `_shared/fine-tune-vendor.ts`
(`deleteTrainingFile`), `_shared/observability.ts` (`langfuseSafeText`),
`_shared/langfuse-host.ts`, `_shared/firecrawl.ts`
(`firecrawlRetentionFields`), `_shared/monitor-url.ts`,
`api/routes/sdk-assistant.ts`, `api/routes/settings-research.ts`
(`/v1/admin/byok/ai-privacy`), migration
`20261202270000_ai_vendor_data_controls.sql`. Console:
`settings/AiPrivacySection.tsx`, `settings/FirecrawlPanel.tsx`,
`AssistantConfigCard.tsx`. Tests: `openrouter-privacy.test.ts`,
`openai-store-false.test.ts`, `fine-tune-openai-file-delete.test.ts`,
`langfuse-privacy.test.ts`, `firecrawl-retention.test.ts`,
`sdk-assistant-platform-key.test.ts`, `ai-privacy-settings-routes.test.ts`,
`firecrawl-report-text.test.ts`.

## Context

Mushi sends report text, code and page content to AI and web vendors. The
2026-12-02 review read each vendor's current terms and Mushi's calls to them,
and found that what we send and what they keep was not controlled in code:

- OpenRouter's `provider.data_collection` defaults to `allow`, so Mushi's own
  OpenRouter calls could reach providers that train on the data.
- OpenAI's chat and responses APIs store responses unless told `store: false`.
- Fine-tune training files stayed in OpenAI's file store after the job ended.
- Langfuse Cloud has no server-side masking. Span metadata, error text and
  score comments were sent as they were, apart from some metadata strings,
  and a Firecrawl search sent its whole query (often report text).
- Firecrawl caches scraped pages unless told `storeInCache: false`.
- The in-app assistant (`POST /v1/sdk/assistant`) fell back to Mushi's own
  key for every project. Its questions come from the app's end users, who
  never agreed to Mushi's vendors, and its rate cap failed open.
- The privacy page did not name the cloud coding agents (Cursor and the
  models it runs, GitHub Copilot) or OpenRouter's upstream providers, and did
  not say how long providers keep data.

Live probes on 2026-12-02 settled two facts. `provider` is honoured on
OpenRouter's `/embeddings` as well as `/chat/completions` (a bogus
`only` list answers 404; `zdr: true` moves `text-embedding-3-small` from
OpenAI to Azure). And no request field excludes OpenRouter endpoints that keep
data flagged for abuse review ("Safety Retention"); only the account setting
"ZDR only" does.

## Decision

1. **Mushi's own OpenRouter calls never reach a provider that trains.**
   `withPlatformRoute` adds `provider.data_collection: 'deny'` to every
   OpenRouter candidate; a route row's own `provider` values win. This is a
   no-training control, not a no-retention one, and copy says so ("providers
   that don't train", never "don't keep").
2. **No account-wide "ZDR only" and no forced `zdr` on Mushi's routes.**
   `zdr: true` drops first-party OpenAI and Anthropic endpoints, moves every
   call to Azure, Bedrock or Vertex, and fails for models those don't host.
   Decided 2026-12-02 by the team lead.
3. **A project setting for its own OpenRouter keys**,
   `project_settings.openrouter_privacy`, default `off`:
   - `no_training` sends `data_collection: 'deny'`;
   - `zero_retention` also sends `zdr: true`, and Mushi's own keys are never
     used for the project (they cannot promise zero retention): the env step
     of `resolveLlmKeys`, `withPlatformRoute` and the embeddings env path
     refuse with a plain error.
   It covers chat, structured output and embeddings. When OpenRouter has no
   provider that meets the setting (404), the call fails with
   `AI_PRIVACY_NO_PROVIDER` and OpenRouter's own text; it never falls back to a
   less private route. The console says that Safety Retention endpoints are
   only excluded by the OpenRouter account's "ZDR only" setting.
4. **OpenAI keeps nothing after the call.** Every chat and responses call
   sends `store: false` (`withMaxCompletionTokens`, the fine-tune predictor);
   a guard test fails on any new raw call without it. A fine-tune job's
   training file is deleted when the job succeeds, fails or is cancelled, and
   the deletion is recorded in the job's metrics.
5. **Langfuse gets scrubbed, short text.** `observability.ts` runs every
   string attribute (nested metadata included), the span status message and
   score comments through the PII scrubber and caps them (1,000 characters,
   500 for messages). A Firecrawl search trace keeps the query's length and a
   hash; a URL keeps its origin and path. With no host set, traces go to the
   Japan region (`jp.cloud.langfuse.com`).
6. **Firecrawl keeps no copy.** Every scrape, batch scrape and search-result
   scrape, and every customer-page load built by `monitorScrapeBody`, sends
   `storeInCache: false`. `project_settings.firecrawl_zdr` (default off) adds
   `zeroDataRetention: true` and search `enterprise: ['zdr']` for teams whose
   Firecrawl plan has it. Firecrawl has no data-processing agreement on
   Mushi's plan (DPA review G-27), so the only report-derived text it gets is
   the error message with URLs, IDs, long numbers and email addresses removed
   (`knownIssueQuery`). The fix worker's web search used to send the report
   summary or the first 200 characters of the description; it now sends that
   same stripped error, or nothing.
7. **The in-app assistant runs on the project's own key.**
   `project_settings.assistant_use_platform_key`, default off, lets Mushi's
   key answer when the project has none. With neither, the route answers
   `503 ASSISTANT_NEEDS_KEY` with a plain message. When the hourly cap cannot
   be checked, Mushi's key is not used (`503 ASSISTANT_UNAVAILABLE` if there
   is no own key). The migration turns the setting on for projects that had
   the assistant on before this change (one project on 2026-12-02), so their
   end users see no change; every other project starts with it off.
8. **The privacy page tells the truth** (version 9): what Anthropic and
   OpenAI keep (up to 30 days for abuse checks, no training on API data),
   that Mushi asks for no-training OpenRouter providers, what the
   zero-retention routes do and the Safety Retention caveat, the cloud coding
   agents (on the customer's own key, or on Mushi's Cursor account when the
   customer has none and one is set up), and the assistant's key rule. The
   web widget tells users plainly when the assistant has no key. The same
   version folds in the DPA and SOC 2 review corrections: which calls are
   scrubbed (fix and review calls are not yet), the transfer safeguard for
   each US sub-processor (most rely on contract, not the Data Privacy
   Framework), backups as they are (daily, 7 days, no point-in-time recovery;
   the host may keep backups and logs up to 365 days), the APPI foreign
   provision wording, operator notices to Slack and Discord, and 30 days'
   notice before a new sub-processor.

Every setting change is audited; viewers cannot change the AI privacy level.
Code deployed before the migration reads the missing columns as their
defaults (PostgREST `42703`), and the console sends a new setting only when
the user changes it, so existing saves keep working. Saving one of the new
settings needs the migration: apply `20261202270000` before deploying `api`
and the console.

## Consequences

- A project on `zero_retention` with no key of its own gets an error instead of
  an answer from Mushi's keys. That is the point of the setting, and the
  console says it when the setting is chosen.
- Some OpenRouter models fail on `zero_retention` (no ZDR endpoint). The error
  names the setting and where to change it.
- The exact OpenRouter 404 text for "no provider meets the data policy" was
  not reproduced live (every model tried had a ZDR endpoint), so any 404
  while a policy is active is reported as `AI_PRIVACY_NO_PROVIDER`.
- Projects that turn on the assistant after this change and have no AI key see
  `ASSISTANT_NEEDS_KEY` until they add one or turn on Mushi's key.
- Self-hosters who set no Langfuse host now send traces to the Japan region;
  keys made in the EU region must set `LANGFUSE_BASE_URL` (or
  `LANGFUSE_HOST`) to `https://cloud.langfuse.com`.
- Langfuse traces carry less text, so some debugging needs the database row
  instead of the trace.
