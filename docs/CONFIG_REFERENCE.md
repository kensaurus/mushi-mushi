# Mushi Mushi · Configuration reference

> Auto-generated from [`apps/admin/src/lib/configDocs.ts`](../apps/admin/src/lib/configDocs.ts).
> Do not edit by hand — run `pnpm gen:config-docs` instead.

_130 configuration knobs across 19 sections · last regenerated 2026-12-14._

Every knob in the admin console has an in-app `i` icon next to it that opens a longer-form explanation. The same content is mirrored here so you can search, link, and review configuration choices outside the app.

## Contents

- [Settings → General](#settings-general) (14)
- [Settings → AI keys (BYOK)](#settings-ai-keys-byok-) (4)
- [Settings → Web tools (Firecrawl)](#settings-web-tools-firecrawl-) (4)
- [Settings → SDK & connection (debug logging)](#settings-sdk-connection-debug-logging-) (1)
- [Projects](#projects) (8)
- [Integrations](#integrations) (35)
- [Storage (BYO)](#storage-byo-) (9)
- [Compliance](#compliance) (7)
- [SSO](#sso) (4)
- [Prompt Lab](#prompt-lab) (4)
- [Marketplace plugins](#marketplace-plugins) (3)
- [Anti-gaming](#anti-gaming) (3)
- [Notifications](#notifications) (2)
- [Intelligence](#intelligence) (1)
- [Billing](#billing) (6)
- [Onboarding](#onboarding) (2)
- [MCP install](#mcp-install) (1)
- [SDK install card](#sdk-install-card) (17)
- [Settings → Page-aware assistant](#settings-page-aware-assistant) (5)

## Settings → General

<a id="settings-general"></a>

### Slack Channel ID

<a id="settings-general-slack-channel-id"></a>

`settings.general.slack_channel_id`

**Summary** — Optional Slack channel ID (e.g. C01234ABCDE) for direct @mention routing alongside the webhook.

**How it works** — The classify-report and fast-filter edge functions read this channel ID and pass it to chat.postMessage (bot token path) so notifications land in your chosen channel. The Slack bot must be invited to the channel first (/invite @mushi in Slack). Pairs with the bot token (SLACK_BOT_TOKEN env secret) — set both for threaded replies when you start a fix from Slack.

**Default** — `unset`

**Where it lives** — table `project_settings.slack_channel_id` · endpoint `PATCH /v1/admin/settings` · read by `classify-report edge function`, `fast-filter edge function`, `slack-interactions edge function`

**When to change** — Set to your Slack channel ID (e.g. C0B82A322RW — found in channel Details) whenever you want new report notifications delivered there. Use "Send test" in General Settings to verify.

### Slack Webhook URL

<a id="settings-general-slack-webhook-url"></a>

`settings.general.slack_webhook_url`

**Summary** — Posts new high-severity reports and weekly digests to this Slack webhook.

**How it works** — When a report is classified at high severity or above (or via the weekly summary cron), Mushi Mushi sends a formatted Slack message to this URL. Leave blank to disable Slack delivery without affecting in-app notifications.

**Default** — `unset (Slack disabled)`

**Where it lives** — table `project_settings.slack_webhook_url` · endpoint `PATCH /v1/admin/settings` · read by `classify-report edge function`, `judge-batch edge function`, `slack-interactions edge function`

**When to change** — Set this on day 1 if your team reviews bugs from Slack. Rotate it whenever the channel owner changes — webhooks don't expire, so a stale URL keeps posting until you replace it.

### Sentry DSN

<a id="settings-general-sentry-dsn"></a>

`settings.general.sentry_dsn`

**Summary** — Your app’s Sentry DSN, saved so Mushi Mushi knows this project reports crashes to Sentry.

**How it works** — Validated on save (a sentry.io host, or a self-hosted host the operator allows). Mushi Mushi does not send events to this DSN: it only reads it as a sign that Sentry is connected, on the Settings page, the portfolio view and the app recipe. Issue import, enrichment and resolve-on-merge use the org slug and auth token on the Sentry card instead.

**Default** — `unset`

**Where it lives** — table `project_settings.sentry_dsn` · endpoint `PATCH /v1/admin/settings` · read by `api edge function (GET /v1/admin/settings, portfolio and app recipe: "Sentry connected")`, `_shared/recipe-phase2.ts (crash-reporting check)`

**When to change** — Set it when your app sends crashes to Sentry, so the portfolio and app recipe show Sentry as connected. Leave it empty if you don’t use Sentry; inbound Sentry webhooks need the webhook secret, not this.

### Sentry Webhook Secret

<a id="settings-general-sentry-webhook-secret"></a>

`settings.general.sentry_webhook_secret`

**Summary** — Client Secret of the Sentry internal integration that sends issue, alert and user-feedback webhooks to Mushi Mushi.

**How it works** — Stored in Vault. The Sentry webhook handler verifies the `Sentry-Hook-Signature` HMAC against this secret, requires a `Sentry-Hook-Timestamp` within 5 minutes, and rejects a `Request-ID` or body it already accepted. Mismatch → 401, the delivery is dropped. Copy it from Sentry → Settings → Developer Settings → your internal integration → Client Secret.

**Default** — `unset (inbound disabled)`

**Where it lives** — table `project_settings.sentry_webhook_secret (Vault)` · endpoint `PATCH /v1/admin/settings` · read by `POST /v1/webhooks/sentry (api route)`, `POST /v1/webhooks/sentry/seer (api route)`

**When to change** — Set this once when wiring inbound Sentry user feedback. Rotate it together with the Sentry-side value — never one without the other or every payload starts failing signature verification.

### Consume Sentry User Feedback

<a id="settings-general-sentry-consume-user-feedback"></a>

`settings.general.sentry_consume_user_feedback`

**Summary** — When enabled, Sentry user-feedback submissions are mirrored into the Mushi Mushi report queue.

**How it works** — Drives the inbound webhook handler. With the toggle on, every Sentry user-feedback event creates a fresh report (deduplicated by Sentry event id). With it off, payloads are acknowledged but ignored — useful when you want webhook signing wired without yet doubling your queue volume.

**Default** — `true`

**Where it lives** — table `project_settings.sentry_consume_user_feedback` · endpoint `PATCH /v1/admin/settings` · read by `POST /v1/webhooks/sentry (api route)`

**When to change** — Turn off temporarily when piloting Sentry on a noisy public app — re-enable once you're happy with the volume and your routing rules are in place.

### Classification model

<a id="settings-general-stage2-model"></a>

`settings.general.stage2_model`

**Summary** — Which LLM writes the plain-English read on each report after noise is filtered out.

**How it works** — Stage 2 is the deep classifier — it labels severity, category, intent, dedup hints, and reproduction steps. The choice trades cost vs depth: Sonnet 5.5 is the recommended default; Opus is slow but catches subtle cases; Haiku 5.5 costs about a twentieth of Sonnet 5.5 but is rougher. The selected model is read on every report, so changes apply immediately to new traffic.

**Default** — `claude-sonnet-5-5`

**Recommended** — `claude-opus-5-5`. The diagnosis reads code and logs to find a root cause: the agentic coding and knowledge work Opus 5.5 is built for, and Anthropic suggests starting most workloads there. It costs about twice Sonnet 5.5 ($4 / $20 against $2 / $10 per million tokens), once per report that reaches diagnosis. Sources: [Anthropic: Models overview](https://platform.claude.com/docs/en/models/overview), [Anthropic: Choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model) (read 2026-10-22).

**Where it lives** — table `project_settings.stage2_model` · endpoint `PATCH /v1/admin/settings` · read by `classify-report edge function`

**When to change** — Stay on Sonnet 5.5 unless cost is biting (drop to Haiku) or you're finding misses on subtle pattern reports (try Opus on a small slice via Prompt Lab first).

**Learn more** — [Architecture overview](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Quick check model

<a id="settings-general-stage1-model"></a>

`settings.general.stage1_model`

**Summary** — Which Claude model runs the fast first pass on every report.

**How it works** — Stage 1 reads each new report, filters spam and test noise, and sorts the easy bugs. Only reports it is unsure about go on to the triage model. Haiku 4.5 is the default; Haiku 5.5 costs a tenth as much per token. Only Claude models are accepted, because Stage 1 calls Claude first and OpenAI only as a fallback.

**Default** — `claude-haiku-4-5 (stored as claude-haiku-4-5-20251001, the same model)`

**Recommended** — `claude-haiku-5-5`. The quick check sorts every report: high-volume classification, which Anthropic positions Haiku for. Haiku 5.5 costs a tenth of Haiku 4.5 ($0.10 / $0.50 against $1 / $5 per million tokens). Sources: [Anthropic: Models overview](https://platform.claude.com/docs/en/models/overview), [Anthropic: Choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model) (read 2026-10-22).

**Where it lives** — table `project_settings.stage1_model` · endpoint `PATCH /v1/admin/settings` · read by `fast-filter edge function`

**When to change** — Pick Haiku 5.5 to cut the cost of every report. Check the Review scores after a week to see whether triage quality held.

**Learn more** — [Architecture overview](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Review model

<a id="settings-general-judge-model"></a>

`settings.general.judge_model`

**Summary** — Which Claude model Review uses to check a sample of triage results.

**How it works** — Review re-reads classified reports and scores the triage for accuracy, severity, component and reproduction steps. Sonnet 5.5 is the default. Haiku 5.5 is much cheaper, but Review on the same model as the triage tends to agree with it, so scores read more generously.

**Default** — `claude-sonnet-5-5`

**Recommended** — `claude-sonnet-5-5`. Never the model it checks: a model scores text it finds more probable higher (self-preference). With diagnosis on Opus 5.5, Sonnet 5.5 checks it from outside at half the price. Sources: [Adaline: LLM-as-a-judge reliability and bias (2026-04-08)](https://www.adaline.ai/blog/llm-as-a-judge-reliability-bias), [Future AGI: Evaluating LLM judge bias mitigation (2026)](https://futureagi.com/blog/evaluating-llm-judge-bias-mitigation-2026/) (read 2026-10-22).

**Where it lives** — table `project_settings.judge_model` · endpoint `PATCH /v1/admin/settings` · read by `judge-batch edge function`

**When to change** — Pick Haiku 5.5 when cost matters more than an independent second opinion.

**Learn more** — [About triage grading](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Fix model

<a id="settings-general-fix-model"></a>

`settings.general.fix_model`

**Summary** — Which Claude model Mushi Mushi's own fix agent writes code fixes with.

**How it works** — When Mushi Mushi drafts a fix itself (agent claude_code), it sends the report, the relevant files and your repo context to this model and turns its edits into a draft pull request. Sonnet 5.5 is the default. Haiku 5.5 costs a twentieth as much and suits small, local fixes; Opus 5.5 costs twice as much and suits hard, cross-file bugs. Cursor Cloud and GitHub cloud agents use their own model settings.

**Default** — `claude-sonnet-5-5`

**Recommended** — `claude-opus-5-5`. Writing a fix is agentic coding, which Anthropic recommends Opus 5.5 for. A fix that fails review costs another run, so the stronger model is usually cheaper per merged fix. Sources: [Anthropic: Choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model) (read 2026-10-22).

**Where it lives** — table `project_settings.claude_default_model` · endpoint `PATCH /v1/admin/settings` · read by `fix-worker edge function`

**When to change** — Pick Haiku 5.5 when fixes are the bulk of your AI spend; review its draft pull requests a little more closely.

**Learn more** — [Architecture overview](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Review cloud agent pull requests

<a id="settings-general-agent-pr-review"></a>

`settings.general.agent_pr_review`

**Summary** — On by default. Claude Opus 5.5 reviews every pull request a cloud coding agent (Cursor, GitHub) opens as a fix, and a "hold" verdict stops Mushi Mushi from merging it until you override.

**How it works** — When a Cursor Cloud or GitHub cloud agent finishes with a pull request, Mushi Mushi sends the bug report, the pull request description, its CI state and the diff (up to about 100,000 characters; for a larger diff, the file list and the biggest changes) to Claude Opus 5.5 on your own Anthropic key. The review checks whether the change fixes the bug, what it breaks or removes, decisions it took on its own, whether its tests prove the fix, and security. It answers merge, fix first or hold, adds the result to the fix timeline and posts one comment on the pull request. Merging from the console, the CLI or merge_fix refuses a hold; a project member can merge anyway from the console with a reason. New commits are reviewed again, and the last verdict applies until that review finishes. Without an Anthropic key the review is skipped and the fix shows "Review skipped". A review usually costs $0.05 to $0.20 on your key, at most about $0.90 with retries.

**Default** — `true (on; needs an Anthropic key)`

**Recommended** — `on`. On 2026-10-21 the review said hold on 41% of agent PRs and fix first on 32%; without it those would reach merge on a green CI alone. Sources: [ADR 0035: verified fixes (live data, 2026-10-21)](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0035-verified-fixes-merge-on-proof-not-on-a-verdict.md), [ADR 0030: agent PR review gate](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0030-agent-pr-review-gate.md) (read 2026-10-22).

**Where it lives** — table `project_settings.agent_pr_review_enabled` · endpoint `PATCH /v1/admin/settings` · read by `agent-pr-review edge function`, `POST /v1/admin/fixes/:id/merge (the hold gate reads fix_reviews)`

**When to change** — Leave it on while cloud agents open pull requests for you, especially in spend-down mode. Turn it off only if another reviewer already checks every agent pull request before it merges.

**Learn more** — [Agent PR review](https://kensaur.us/mushi-mushi/docs/concepts/agent-pr-review)

### Noise filter confidence

<a id="settings-general-stage1-confidence-threshold"></a>

`settings.general.stage1_confidence_threshold`

**Summary** — How confident Mushi Mushi must be that a report is spam or test noise before dropping it.

**How it works** — Every inbound report runs through Stage 1 (the quick check model, Haiku 4.5 by default). If the model says "this is spam/test/noise" with confidence ≥ this threshold, the report is dropped before Stage 2 spends tokens on it. Higher = more strict (more reports survive to Stage 2, fewer false drops); lower = more aggressive culling (cheaper, slightly more false drops).

**Default** — `0.85` · range `0.50 – 0.99`

**Where it lives** — table `project_settings.stage1_confidence_threshold` · endpoint `PATCH /v1/admin/settings` · read by `fast-filter edge function`

**When to change** — Raise to 0.90+ if you suspect Stage 1 is dropping real reports (check Anti-Gaming for "fast-filter rejected" with low confidence margins). Lower to ~0.70 if a public-facing form is flooding the queue with obvious noise.

**Learn more** — [Architecture overview](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Dedup Similarity Threshold

<a id="settings-general-dedup-threshold"></a>

`settings.general.dedup_threshold`

**Summary** — Cosine similarity above which two reports are merged as duplicates instead of stored separately.

**How it works** — After a report is embedded, a pgvector lookup finds the nearest existing report by embedding distance. If similarity ≥ the threshold, the new report is attached to the existing cluster (its `dup_of` points at the canonical id and the cluster's occurrence count ticks up). Below it, the report stays separate. The grouping step (fast-filter → `suggestGrouping`) reads this value for every new report; an unset or out-of-range value falls back to 0.82.

**Default** — `0.82` · range `0.50 – 0.99`

**Where it lives** — table `project_settings.dedup_threshold` · endpoint `PATCH /v1/admin/settings` · read by `fast-filter edge function (suggestGrouping)`

**When to change** — Changing it has no effect yet (see above). Once grouping reads it: raise to 0.88+ if you're seeing false merges (different bugs being lumped together), lower to ~0.75 if the same regression keeps appearing as separate reports.

### Fix Branch Template

<a id="settings-general-fix-branch-template"></a>

`settings.general.fix_branch_template`

**Summary** — Branch name pattern when Mushi Mushi opens a draft fix PR on GitHub.

**How it works** — When Mushi Mushi opens a PR, it names the branch from this pattern. The default is `mushi/fix-{id6}`: `mushi/fix-` and the first 6 characters of the report id, longer only when another bug already uses that name. One branch per bug: a retry pushes a new commit to the same branch and pull request. A custom name must look like `<type>/MUSHI-<reportId>-<words>`: a type (`bugfix/`, `feature/`, `hotfix/`, `refactor/`, `chore/`, `docs/`, `test/` or `ci/`), then `MUSHI-{reportId}-`, then lowercase words, `{category}`, `{date}` (`YYYY-MM-DD`, UTC) or `{shortId}` (the first 8 characters of the report id).

**Default** — `mushi/fix-{id6}`

**Where it lives** — table `project_settings.fix_branch_template` · endpoint `PATCH /v1/admin/settings` · read by `fix-worker edge function`

**When to change** — Keep the default unless your team has a branch convention. A custom name (e.g. `hotfix/MUSHI-{reportId}-{date}`) needs the `MUSHI-{reportId}-` part: it keeps each branch unique and links the PR back to its report.

### Supabase project ref

<a id="settings-general-supabase-project-ref"></a>

`settings.general.supabase_project_ref`

**Summary** — Links this Mushi Mushi project to your app’s Supabase project so diagnoses can read its schema, advisors, edge functions and logs.

**How it works** — The ref is the 20-character id in `https://<ref>.supabase.co`. Mushi Mushi reads that one project with the Supabase access token you add under Settings → AI keys → Supabase, in read-only mode and with SELECT queries only. The token is checked against this ref, so save the ref first. Clearing the ref unlinks the project; the token stays in Vault until you remove it.

**Default** — `Not linked`

**Where it lives** — table `project_settings.supabase_project_ref` · endpoint `PATCH /v1/admin/settings` · read by `backend-drift-scanner`, `api (recipe, backend, db-advisors, fullstack-audit)`, `integration-health-probe`

**When to change** — Set it once when your app runs on Supabase. Create a scoped access token for this one project only, with Database, Edge Functions, Advisors and Logs set to Read, and give it an expiry. Change the ref only if the app moves to another Supabase project.

## Settings → AI keys (BYOK)

<a id="settings-ai-keys-byok-"></a>

### Anthropic (Claude) API Key

<a id="settings-byok-anthropic-key"></a>

`settings.byok.anthropic_key`

**Summary** — Your Anthropic key — used to read bugs in plain English and draft fixes. Stored encrypted; only a vault reference is saved in settings.

**How it works** — When set, bug reading and fix drafting bill your Anthropic account instead of platform credits. The key is stored encrypted in Supabase Vault — rotation is instant. When unset, Mushi Mushi falls back to the platform default (if your plan includes one). Powers fast-filter, classify-report, and fix-worker.

**Default** — `unset (uses platform default)`

**Where it lives** — table `project_settings.byok_anthropic_key_ref (Vault)` · endpoint `PUT /v1/admin/byok/anthropic` · read by `fast-filter`, `classify-report`, `fix-worker edge functions`

**When to change** — Set on day 1 if your plan is BYOK-only. Rotate when an engineer with key access leaves, or when Anthropic's usage console shows unfamiliar traffic.

**Learn more** — [Self-hosting & BYOK setup](https://kensaur.us/mushi-mushi/docs/self-hosting)

### OpenAI API key

<a id="settings-byok-openai-key"></a>

`settings.byok.openai_key`

**Summary** — Your OpenAI key: backup when Anthropic is down, search embeddings, Review scoring, and speech-to-text for voice reports.

**How it works** — Used as automatic failover when Anthropic fails, for the embeddings behind search and similar bugs, as the Review fallback, and for voice transcription. OpenRouter keys have their own row; a Base URL here is for other OpenAI-compatible hosts (Azure, Together, Fireworks).

**Default** — `unset (failover disabled)`

**Where it lives** — table `project_settings.byok_openai_key_ref (Vault)` · endpoint `PUT /v1/admin/byok/openai` · read by `fast-filter`, `classify-report`, `judge-batch edge function`

**When to change** — Add this once Anthropic outages start showing up in your error budget — the failover silently kicks in only when this is configured.

### OpenAI Base URL

<a id="settings-byok-openai-base-url"></a>

`settings.byok.openai_base_url`

**Summary** — Override the OpenAI endpoint to send the key to another OpenAI-compatible host such as Azure, Together or Fireworks. OpenRouter keys go in their own row.

**How it works** — The OpenAI client honours this URL for every request. Leave blank to hit `api.openai.com`. The preset chips below populate common gateways so you don't have to remember the exact path.

**Default** — `empty (api.openai.com)`

**Where it lives** — table `project_settings.byok_openai_base_url` · endpoint `PUT /v1/admin/byok/openai` · read by `classify-report edge function`

**When to change** — Set it only for a self-hosted or third-party OpenAI-compatible host. Leave it blank for OpenAI itself; add OpenRouter keys in the OpenRouter row.

### OpenRouter API key

<a id="settings-byok-openrouter-key"></a>

`settings.byok.openrouter_key`

**Summary** — One key for many models. Mushi Mushi uses it as a backup after your OpenAI keys, and shows its remaining credits.

**How it works** — Chat and embedding calls that would go to OpenAI try your OpenAI keys first, then your OpenRouter keys, with OpenRouter model names (`openai/gpt-5.4`). Speech-to-text and fine-tuning stay on OpenAI, which OpenRouter does not serve. "Test" reads the key from OpenRouter for free; the credits line comes from OpenRouter’s /api/v1/key.

**Default** — `unset`

**Where it lives** — table `byok_keys.provider_slug = 'openrouter' (Vault)` · endpoint `POST /v1/admin/byok/keys` · read by `every OpenAI-compatible call through _shared/byok.ts (after OpenAI keys)`, `GET /v1/admin/byok/credits`

**When to change** — Add one if you already pay for OpenRouter or want a backup on a different account from OpenAI.

## Settings → Web tools (Firecrawl)

<a id="settings-web-tools-firecrawl-"></a>

### Firecrawl API Key

<a id="settings-firecrawl-api-key"></a>

`settings.firecrawl.api_key`

**Summary** — Your Firecrawl key — lets Mushi Mushi look up docs and release notes while reviewing a bug or drafting a fix.

**How it works** — When set, Research can crawl URLs during review; auto-fix pulls web snippets when local context is thin; a weekly cron checks dependency release notes. Stored encrypted in Vault. Leave unset to skip web research entirely.

**Default** — `unset (web research disabled)`

**Where it lives** — table `project_settings.byok_firecrawl_key_ref (Vault)` · endpoint `PUT /v1/admin/byok/firecrawl` · read by `api edge function (POST /v1/admin/research/search, via _shared/firecrawl.ts)`, `fix-worker edge function`, `library-modernizer edge function`

**When to change** — Add this once you start seeing autofix attempts hit a wall on "library X changed its API". Skip it for offline-first projects or fully air-gapped deployments.

### Firecrawl Allowed Domains

<a id="settings-firecrawl-allowed-domains"></a>

`settings.firecrawl.allowed_domains`

**Summary** — Domain allowlist that bounds which hosts Firecrawl can scrape on your behalf.

**How it works** — One host per line (up to 50). Searches add a `site:` filter for every entry. Page scrapes (the release-notes check) only fetch a URL whose host is an entry or a subdomain of one. An empty list leaves searches unrestricted, but in production it blocks every scrape.

**Default** — `empty (searches unrestricted; scrapes blocked in production)`

**Where it lives** — table `project_settings.firecrawl_allowed_domains` · endpoint `PUT /v1/admin/byok/firecrawl` · read by `_shared/firecrawl.ts (api Research search, fix-worker, library-modernizer)`, `fix-worker edge function`, `library-modernizer edge function`

**When to change** — Lock this down to your stack's docs (`react.dev`, `nextjs.org`, `developer.mozilla.org`, etc.) when compliance demands provenance for any external content the LLM sees. Leave empty for open exploration during early adoption.

### Firecrawl Max Pages per Call

<a id="settings-firecrawl-max-pages-per-call"></a>

`settings.firecrawl.max_pages_per_call`

**Summary** — Hard cap on results a single Firecrawl search can return — prevents one bad request from draining your quota.

**How it works** — Every search through `firecrawlSearch` asks Firecrawl for at most this many results, whatever the calling code requests. The console, the server and the database all allow 1–50. Caps stack: this is the per-call ceiling, on top of any per-day quota set by Firecrawl.

**Default** — `5` · range `1 – 50`

**Recommended** — `5`. Each scraped page costs one Firecrawl credit ($0.001 to $0.005 by plan), and the first few results carry most of the signal. Raise it only when answers cite pages the search missed. Sources: [Firecrawl: Pricing (1 credit per scraped page)](https://www.firecrawl.dev/pricing) (read 2026-10-22).

**Where it lives** — table `project_settings.firecrawl_max_pages_per_call` · endpoint `PUT /v1/admin/byok/firecrawl` · read by `_shared/firecrawl.ts firecrawlSearch (api Research search, fix-worker)`, `fix-worker edge function`

**When to change** — Raise to 10–15 when fix-augmentation is consistently hitting the cap and Review isn't getting enough context. Lower to 2–3 once your Firecrawl bill becomes the noisy line item.

### Search the web for known fixes

<a id="settings-firecrawl-known-issues-search"></a>

`settings.firecrawl.known_issues_search`

**Summary** — Off by default. When on, Mushi Mushi sends the error message from each error report to Firecrawl to search GitHub and Stack Overflow for known fixes.

**How it works** — After a report is classified, Mushi Mushi takes its error message (the Sentry error line or the first console error), removes IDs, URLs and long numbers, and sends what is left (plus the runtime name, such as node) to Firecrawl: its developer index of GitHub issues, pull requests, READMEs and docs first, then a search limited to github.com and stackoverflow.com. The top results appear on the report as "Others who hit this". It runs once per report and again when someone presses Search again, only for reports with a real exception, and needs a Firecrawl key (yours, or Mushi Mushi's shared one). The same setting lets a fix started with little code context search with the same error message. The report's summary and description never go to Firecrawl. About 2-5 Firecrawl credits per lookup.

**Default** — `false (nothing is sent)`

**Recommended** — `off for apps whose error messages can hold personal data; on otherwise`. It sends the scrubbed error message to a third party. Data minimisation says send only what the purpose needs. Sources: [GDPR Article 5: data minimisation and storage limitation](https://gdpr-info.eu/art-5-gdpr/) (read 2026-10-22).

**Where it lives** — table `project_settings.known_issues_search_enabled` · endpoint `PATCH /v1/admin/settings` · read by `classify-report edge function (_shared/known-issues.ts)`, `POST /v1/admin/reports/:id/known-issues (Search again)`, `fix-worker edge function (web search for fix context)`

**When to change** — Turn it on when your error reports often come from libraries (Supabase, React Native, an AI SDK) and you are fine with Firecrawl receiving the scrubbed error text. Leave it off if no report text may leave Mushi Mushi for a third party.

## Settings → SDK & connection (debug logging)

<a id="settings-sdk-connection-debug-logging-"></a>

### Debug Mode

<a id="settings-devtools-debug-mode"></a>

`settings.devtools.debug_mode`

**Summary** — Local-only toggle that prints every API call, auth event, and timing to the browser console.

**How it works** — Persists to `localStorage` under `mushi:debug` and reloads the page so the logger picks up the new mode at boot. Touches no backend state — purely a developer aid for diagnosing admin-side issues.

**Default** — `off`

**When to change** — Flip on when chasing an admin UI bug, then flip back off — the console output is verbose enough that it slows page interactions noticeably.

## Projects

<a id="projects"></a>

### Project name

<a id="projects-create-project"></a>

`projects.create_project`

**Summary** — Names a new app: one per app or environment, the bucket every report, key, and integration is scoped to. Your API key and setup command appear on the next screen.

**How it works** — Project names appear in the switcher, on every report, and in webhook payloads — keep them recognisable to humans. Slugs are auto-derived from the name (lowercased, hyphenated) and used in URLs / API keys, so very short or generic names produce ambiguous slugs across orgs. After you click Create, the success panel shows the Project UUID to paste into the CLI (`MUSHI_PROJECT_ID`).

**Default** — `unset (you must pick a name)`

**Where it lives** — table `projects.name` · endpoint `POST /v1/admin/projects` · read by `api edge function (GET /v1/admin/projects)`, `console ProjectSwitcher`

**When to change** — Set when adding a new app, environment, or customer. Rename later via the API if your team rebrands — slugs persist, names don't affect routing.

### Project ID (UUID)

<a id="projects-project-id-copy"></a>

`projects.project_id_copy`

**Summary** — The UUID your SDK and CLI use as MUSHI_PROJECT_ID — copy from the chip or the post-create success panel.

**How it works** — Every report send and MCP call scopes to this id. The CLI wizard accepts UUID or proj_* slug form; the console always displays the UUID. Click the chip on Projects to copy — paste into `mushi init`, `mushi connect`, or `.env.local`.

**Default** — `auto-generated on create`

**When to change** — Rarely — create a new project instead of reusing IDs across unrelated apps.

### CLI setup mode

<a id="onboarding-cli-setup"></a>

`onboarding.cli_setup`

**Summary** — Deep link opened by `npx mushi-mushi` when you need to add an app first.

**How it works** — URL flag `?setup=cli` on Setup → Steps shows CLI-oriented copy and keeps the success panel visible until you copy the Project ID and CLI commands. Pair with `mushi login` or paste credentials back into the wizard.

**Default** — `/onboarding?tab=steps&setup=cli`

**When to change** — Follow this path whenever the terminal asks for a Project ID you do not have yet.

### API key scope preset

<a id="projects-api-key-scope"></a>

`projects.api_key_scope`

**Summary** — Chooses what a new API key can do — send bugs from your app, read reports in your editor, or both read and write.

**How it works** — Each preset maps to scopes stored on the key — edge functions check scope before serving the call, so a leaked SDK key can't mutate state. SDK send-only = report submission. MCP read = browse reports in Cursor. MCP read + write = start fixes from the editor.

**Default** — `SDK send-only (report:write only)`

**Recommended** — `report:write only for SDK keys`. A key in an app bundle can be read by anyone. Least privilege: give it only what it must do, which for the SDK is sending reports. Sources: [NIST CSRC glossary: least privilege (SP 800-53 Rev. 5)](https://csrc.nist.gov/glossary/term/least_privilege) (read 2026-10-22).

**Where it lives** — table `project_api_keys.scopes (text[])` · endpoint `POST /v1/admin/projects/{id}/keys` · read by `POST /v1/reports (api route)`, `mcp server (@mushi-mushi/mcp)`

**When to change** — Pick `SDK send-only` for keys you ship inside a browser bundle. Pick `MCP read-only` for safely letting an agent browse reports. Only pick `MCP read + write` for trusted local clients with an audit trail.

### Key scope: report submission

<a id="projects-key-scope-report-write"></a>

`projects.key_scope.report_write`

**Summary** — Lets the API key send new bug reports from your app.

**How it works** — Required for the SDK to submit user-reported bugs. Without this scope, `POST /v1/reports` returns 403. Safe to ship in browser bundles — the Edge Function rate-limits per IP and validates payload shape before storing anything.

**Default** — `enabled by default for new keys`

**Where it lives** — table `project_api_keys.scopes (text[])` · endpoint `POST /v1/admin/projects/{id}/keys` · read by `POST /v1/reports (api route)`

**When to change** — Always grant this for keys used by the SDK. Drop it for back-office keys that only need to read state (admin dashboards, MCP read-only).

### Key scope: mcp:read

<a id="projects-key-scope-mcp-read"></a>

`projects.key_scope.mcp_read`

**Summary** — Lets the MCP server expose read-only resources (reports, projects, prompts) to LLM clients.

**How it works** — The MCP server bundled at `packages/mcp` reads this scope to decide which tools / resources to register. Without it, only the public health-probe tools work.

**Default** — `disabled by default — opt-in via the mint dialog`

**Where it lives** — table `project_api_keys.scopes (text[])` · endpoint `POST /v1/admin/projects/{id}/keys` · read by `mcp server (@mushi-mushi/mcp)`

**When to change** — Grant on keys you paste into Claude Desktop / Cursor / Cline so the LLM can read your reports inbox. Pair with `mcp:write` only if you want the LLM to mutate state.

### Key scope: mcp:write

<a id="projects-key-scope-mcp-write"></a>

`projects.key_scope.mcp_write`

**Summary** — Allows MCP tool calls to mutate state — transition report status, start fixes, merge PRs, post replies.

**How it works** — Mutating MCP tools (`dispatch_fix`, `transition_status`, `merge_fix`, `reopen_report`, etc.) gate on this scope. Add it sparingly — anything an LLM can call from a paste-able key, an attacker with the same key can call too.

**Default** — `disabled by default`

**Recommended** — `off unless the agent must change things`. Least privilege: an editor agent that only reads bugs needs mcp:read; add mcp:write when it should triage, start fixes or merge. Sources: [NIST CSRC glossary: least privilege (SP 800-53 Rev. 5)](https://csrc.nist.gov/glossary/term/least_privilege) (read 2026-10-22).

**Where it lives** — table `project_api_keys.scopes (text[])` · endpoint `POST /v1/admin/projects/{id}/keys` · read by `mcp server (@mushi-mushi/mcp)`

**When to change** — Only when you've scoped the key to a single trusted client (e.g. one developer's Cursor) and have an audit trail in place. Revoke + re-mint on personnel changes.

### Active Project

<a id="projects-active-project"></a>

`projects.active_project`

**Summary** — Picks which project's data the entire admin operates on for this session.

**How it works** — Every admin API call carries the active project id in the `X-Mushi-Project-Id` header. Switching here re-issues all queries — there's no manual "reload everything" step. The choice is kept in this browser (localStorage `mushi:active_project_id`, or `?project=` in the URL), not on the server, so each browser keeps its own default.

**Default** — `first project the user has access to`

**When to change** — Switch when reviewing bugs across multiple apps. For SSO orgs, ask the workspace owner to scope your invite so the picker only shows projects you should see.

## Integrations

<a id="integrations"></a>

### Sentry org slug

<a id="integrations-sentry-org-slug"></a>

`integrations.sentry.org_slug`

**Summary** — Identifies your Sentry organization in API calls — the bit after `sentry.io/organizations/`.

**How it works** — Used to scope every Sentry API call (issues, events, Seer root-cause). Wrong slug → 404 on every request and the integration goes red.

**Default** — `unset`

**Where it lives** — table `project_settings.sentry_org_slug` · endpoint `PUT /v1/admin/integrations/platform/sentry` · read by `sentry-seer-poll edge function`, `integration-health-probe edge function`

**When to change** — Set once at install. Update only if Sentry renames your org (rare).

### Sentry project slug

<a id="integrations-sentry-project-slug"></a>

`integrations.sentry.project_slug`

**Summary** — The specific Sentry project Mushi Mushi correlates against for stack traces and breadcrumbs.

**How it works** — Scopes the event search when enriching a report. Leave blank to search across all projects under the org (slower; recommended only for tiny orgs).

**Default** — `unset (org-wide search)`

**Where it lives** — table `project_settings.sentry_project_slug` · endpoint `PUT /v1/admin/integrations/platform/sentry` · read by `sentry-seer-poll edge function`, `api edge function (POST /v1/admin/projects/:id/sentry/import)`

**When to change** — Set this whenever you have more than one Sentry project — the speed-up on enrichment is significant.

### Import new Sentry issues automatically

<a id="integrations-sentry-auto-import"></a>

`integrations.sentry.auto_import`

**Summary** — Every 15 minutes, new unresolved Sentry issues in this app’s Sentry projects become Mushi Mushi reports. No Sentry webhook needed.

**How it works** — The Sentry poll searches each configured Sentry project for unresolved issues seen since its last run (with a 15-minute overlap) and imports them through the same path as “Import existing Sentry issues”: one report per Sentry issue, already-imported issues are linked, not duplicated. A report marked fixed or closed whose issue fires again is reopened. Each new report is triaged like any other.

**Default** — `off`

**Where it lives** — table `project_settings.sentry_auto_import` · endpoint `PUT /v1/admin/integrations/platform/sentry` · read by `sentry-seer-poll edge function`

**When to change** — Turn on when you have not set up a Sentry alert-rule webhook, or want new issues in Mushi Mushi without one. Leave off if every Sentry issue should not cost a triage.

### File slow-page web vitals (Poor INP, LCP, CLS) as signals

<a id="integrations-sentry-web-vitals-signals"></a>

`integrations.sentry.web_vitals_signals`

**Summary** — Sentry issues titled “Poor INP”, “Poor LCP”, “Poor CLS”, “Poor FCP”, “Poor TTFB” or “Poor FID” go to Signals, not Bugs.

**How it works** — A signal is listed on the Bugs page under Signals for 14 days. It gets the quick first check but no full diagnosis and does not count against your plan, unless you promote it to a bug. Rage and dead clicks are always signals. Applies to webhook alerts and the auto-import, not to issues you import by hand. Each one is counted on the Sentry card.

**Default** — `on`

**Where it lives** — table `project_settings.sentry_signal_web_vitals` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `api edge function (Sentry webhook)`, `sentry-seer-poll edge function (auto-import)`

**When to change** — Turn off when slow pages are bugs you want diagnosed one by one.

### Also file as signals: titles containing

<a id="integrations-sentry-signal-title-patterns"></a>

`integrations.sentry.signal_title_patterns`

**Summary** — Sentry issues whose title contains any of these words go to Signals, not Bugs.

**How it works** — Case-insensitive text, not a regular expression; up to 20, separated by commas. Useful for errors that are not bugs in your code, such as an update download that failed on a bad connection (“Failed to download from”) or a gateway timeout.

**Default** — `none`

**Where it lives** — table `project_settings.sentry_signal_title_patterns (text[])` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `api edge function (Sentry webhook)`, `sentry-seer-poll edge function (auto-import)`

**When to change** — Add a pattern when the same kind of noise keeps arriving as bugs.

### Lowest level to file

<a id="integrations-sentry-min-level"></a>

`integrations.sentry.min_level`

**Summary** — Sentry issues below this level are not filed at all.

**How it works** — Levels from lowest: debug, info, warning, error, fatal. A skipped issue is counted on the Sentry card, so you can see what was left out. Issues you import by hand are always filed.

**Default** — `every level`

**Where it lives** — table `project_settings.sentry_min_level` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `api edge function (Sentry webhook)`, `sentry-seer-poll edge function (auto-import)`

**When to change** — Set it to error when warnings in Sentry are mostly noise for this app.

### Events or users before it is a bug

<a id="integrations-sentry-min-events"></a>

`integrations.sentry.min_events`

**Summary** — A Sentry issue seen fewer times (or by fewer users) than this waits in Signals; it becomes a bug, and is diagnosed, once it reaches it.

**How it works** — Only the automatic import (every 15 minutes) checks the counts again: Sentry alerts carry no counts, and issue webhooks fire once, when the issue is created. With the automatic import off, an issue under the minimum stays in Signals and leaves after 14 days unless you promote it. A delivery with no counts at all (an issue alert) is filed as a bug as before. Either minimum can be empty.

**Default** — `no minimum` · range `1–100000`

**Where it lives** — table `project_settings.sentry_min_events / sentry_min_users` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `api edge function (Sentry webhook)`, `sentry-seer-poll edge function (auto-import)`

**When to change** — Set a small minimum (for example 3 events) when one-off errors cost you diagnoses.

### Only these environments

<a id="integrations-sentry-environments"></a>

`integrations.sentry.environments`

**Summary** — Only Sentry issues from these environments are filed. Empty means every environment.

**How it works** — Compared with the issue’s environment, ignoring case; up to 20, separated by commas. An issue that names no environment is filed. A skipped issue is counted on the Sentry card.

**Default** — `every environment`

**Where it lives** — table `project_settings.sentry_environments (text[])` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `api edge function (Sentry webhook)`, `sentry-seer-poll edge function (auto-import)`

**When to change** — Set it to production when staging or local errors reach the same Sentry project.

### Say why on the Sentry issue, with a link to the report

<a id="integrations-sentry-verdict-comments"></a>

`integrations.sentry.verdict_comments`

**Summary** — When a fix agent ends without a pull request, Mushi Mushi comments on the linked Sentry issue with the agent’s reason and the report link.

**How it works** — Once per Sentry issue and verdict (“needs a person”, “nothing in the code explains it”, “the code is in another repo”), whichever agent reached it: cloud agents, `mushi work` and MCP. A failed comment is tried again on the next verdict and shows on the report’s fix timeline. Needs a Sentry token with event:write.

**Default** — `on`

**Where it lives** — table `project_settings.sentry_verdict_comments` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `agent-status-poll / cursor-webhook (cloud agents)`, `api edge function (PATCH /v1/admin/fixes/:id)`

**When to change** — Turn off when your team does not want Mushi Mushi writing in Sentry.

### Archive it in Sentry when nothing in the code explains it

<a id="integrations-sentry-archive-not-actionable"></a>

`integrations.sentry.archive_not_actionable`

**Summary** — When a fix agent finds nothing in the code it can tie the issue to, Mushi Mushi archives the Sentry issue until it escalates.

**How it works** — Sentry brings an archived issue back if it gets worse. A “needs a person” or “wrong repo” verdict never archives. An issue that belongs to another app’s Sentry project is never touched.

**Default** — `on`

**Where it lives** — table `project_settings.sentry_archive_not_actionable` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `agent-status-poll / cursor-webhook (cloud agents)`, `api edge function (PATCH /v1/admin/fixes/:id)`

**When to change** — Turn off when you want every unresolved issue to stay in Sentry’s list until a person closes it.

### Assign issues that need a person to

<a id="integrations-sentry-assignee"></a>

`integrations.sentry.assignee`

**Summary** — The Sentry user or team a “needs a person” verdict is assigned to.

**How it works** — What Sentry accepts for an assignee: `user:<id>`, `team:<id>`, a username or an email. Empty means nobody is assigned; the comment still says it needs a person.

**Default** — `nobody`

**Where it lives** — table `project_settings.sentry_assignee` · endpoint `PUT /v1/admin/projects/:id/sentry/policy` · read by `agent-status-poll / cursor-webhook (cloud agents)`, `api edge function (PATCH /v1/admin/fixes/:id)`

**When to change** — Set it to the person or team who decides product questions for this app.

### Sentry auth token

<a id="integrations-sentry-auth-token"></a>

`integrations.sentry.auth_token`

**Summary** — Sentry token granting `project:read` + `event:read` (import, enrichment) and `event:write` (resolve the issue when a Mushi Mushi fix merges).

**How it works** — Stored as a vault reference (`vault://id`) — never in plaintext. Used to import existing issues, fetch the matching event payload for a report, and resolve linked Sentry issues when their fix PR merges.

**Default** — `unset (enrichment disabled)`

**Where it lives** — table `project_settings.sentry_auth_token_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/sentry` · read by `sentry-seer-poll edge function`, `integration-health-probe edge function`, `POST /v1/admin/projects/:id/sentry/import (api route)`, `finalizeFixMerge (_shared/fix-merge.ts)`

**When to change** — Rotate quarterly, or whenever the issuing user leaves the org.

### Langfuse host

<a id="integrations-langfuse-host"></a>

`integrations.langfuse.host`

**Summary** — Base URL of your Langfuse instance — cloud or self-hosted.

**How it works** — Saved per project and checked by the integration health probe, which calls this host with the key pair. Mushi Mushi’s own LLM traces (Stage 1, Stage 2, fix-worker, judge) do not use it: they go to the deployment’s `LANGFUSE_*` environment settings.

**Default** — `unset (falls back to the deployment’s LANGFUSE_BASE_URL on the card)`

**Where it lives** — table `project_settings.langfuse_host` · endpoint `PUT /v1/admin/integrations/platform/langfuse` · read by `integration-health-probe edge function (credential probe)`, `api edge function (GET /v1/admin/integrations/platform)`

**When to change** — Set it when you want the Integrations page to check your own Langfuse project. It does not redirect Mushi Mushi’s LLM traces.

### Langfuse public key

<a id="integrations-langfuse-public-key"></a>

`integrations.langfuse.public_key`

**Summary** — Pairs with the secret key for HTTP Basic auth against the Langfuse ingest endpoint.

**How it works** — Stored in Vault. The integration health probe sends it as the username of HTTP Basic auth when it checks your Langfuse host. Mushi Mushi’s own LLM traces use the deployment’s `LANGFUSE_PUBLIC_KEY`, not this.

**Default** — `unset`

**Where it lives** — table `project_settings.langfuse_public_key_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/langfuse` · read by `integration-health-probe edge function (credential probe)`

**When to change** — Rotate together with the secret key whenever you suspect either is leaked.

### Langfuse secret key

<a id="integrations-langfuse-secret-key"></a>

`integrations.langfuse.secret_key`

**Summary** — Secret half of the Langfuse key pair the Integrations page checks your Langfuse project with.

**How it works** — Stored in Vault. The integration health probe sends it as the password of HTTP Basic auth when it checks your Langfuse host. Mushi Mushi’s own LLM traces use the deployment’s `LANGFUSE_SECRET_KEY`, not this.

**Default** — `unset`

**Where it lives** — table `project_settings.langfuse_secret_key_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/langfuse` · read by `integration-health-probe edge function (credential probe)`

**When to change** — Rotate quarterly, or immediately on any suspicion of leak.

### GitHub repo URL

<a id="integrations-github-repo-url"></a>

`integrations.github.repo_url`

**Summary** — The code repository the auto-fix worker opens draft PRs against.

**How it works** — Full HTTPS URL (SSH URLs are normalised). The fix-worker clones the default branch, applies the LLM patch on a feature branch, and pushes a draft PR with the report id in the body.

**Default** — `unset (autofix disabled)`

**Where it lives** — table `project_settings.github_repo_url` · endpoint `PUT /v1/admin/integrations/platform/github` · read by `fix-worker edge function`

**When to change** — Set when you graduate from "review only" to "Mushi Mushi opens PRs". Typically the production repo, not a sandbox.

### GitHub default branch

<a id="integrations-github-default-branch"></a>

`integrations.github.default_branch`

**Summary** — The repo’s default branch as saved on the GitHub card.

**How it works** — The branch fix PRs are opened against when the connected repo has none of its own. The fix-worker takes the PR base from the primary connected repo (`project_repos.default_branch`) first, then this branch, then `main`. "Apply to projects" copies it to your other projects.

**Default** — `unset`

**Where it lives** — table `project_settings.github_default_branch` · endpoint `PUT /v1/admin/integrations/platform/github` · read by `fix-worker edge function (when project_repos.default_branch is empty)`, `api edge function (GET /v1/admin/integrations/platform, POST …/platform/github/apply)`

**When to change** — Keep it matching your repo's default branch, for example `master` for an older repo. A branch set on the connected repo wins over this one.

### GitHub installation token

<a id="integrations-github-installation-token"></a>

`integrations.github.installation_token`

**Summary** — GitHub App installation token (preferred) or fine-grained PAT used to push branches and open PRs.

**How it works** — Needs `Contents:write` + `Pull requests:write` on the target repo. Stored as a vault reference. App tokens are preferred — they auto-rotate and have a shorter blast radius than PATs.

**Default** — `unset`

**Where it lives** — table `project_settings.github_installation_token_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/github` · read by `fix-worker edge function`

**When to change** — Re-issue when the GitHub App is uninstalled/reinstalled, or when a PAT hits its expiry.

### GitHub webhook secret

<a id="integrations-github-webhook-secret"></a>

`integrations.github.webhook_secret`

**Summary** — HMAC secret that authenticates inbound check-run, check-suite and push webhooks from GitHub.

**How it works** — Mushi Mushi's webhook route (`POST /v1/webhooks/github`) verifies the `X-Hub-Signature-256` header against this secret. Without a match → 401, the event is dropped. The same value must be set in the GitHub repo Settings → Webhooks.

**Default** — `unset (CI sync disabled)`

**Where it lives** — table `project_settings.github_webhook_secret (Vault)` · endpoint `PUT /v1/admin/integrations/platform/github` · read by `api edge function (POST /v1/webhooks/github)`

**When to change** — Set this once you want PR check-run conclusions (CI passing/failing) reflected in the Auto-Fix Pipeline UI.

### Cursor API key

<a id="integrations-cursor-cloud-api-key"></a>

`integrations.cursor_cloud.api_key`

**Summary** — Cursor API key Mushi Mushi uses to start Cursor Cloud Agent runs that draft a fix PR.

**How it works** — Stored in Vault. When a fix is sent to the `cursor_cloud` agent, the fix-worker starts a Cursor Cloud Agent run with this key against the repo from the GitHub card, and the status poller uses it to follow the run. Skill-pipeline steps in cloud mode use it too. Connect GitHub first: Cursor needs the repo URL and token.

**Default** — `unset (Cursor fixes unavailable)`

**Where it lives** — table `project_settings.cursor_api_key_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/cursor_cloud` · read by `fix-worker edge function (via _shared/agent-adapters.ts)`, `agent-status-poll edge function`, `api edge function (skill pipeline steps, via _shared/plugins.ts)`, `integration-health-probe edge function`

**When to change** — Set it when you want "Send to Cursor" on reports. Rotate it in the Cursor dashboard whenever someone with access to it leaves.

### Cursor default model

<a id="integrations-cursor-cloud-default-model"></a>

`integrations.cursor_cloud.default_model`

**Summary** — Cursor model slug for agent runs Mushi Mushi starts.

**How it works** — Passed as the model on each Cursor Cloud Agent run: fixes, review changes, merge conflicts, skill-pipeline steps and the story mapper. When empty, no Cursor agent starts, and the fix or step says why: Mushi Mushi never lets Cursor pick a model nobody chose.

**Default** — `none (a model must be chosen)`

**Where it lives** — table `project_settings.cursor_default_model` · endpoint `PUT /v1/admin/integrations/platform/cursor_cloud` · read by `fix-worker edge function`, `story-mapper edge function`, `api edge function (skill pipeline steps, via _shared/plugins.ts)`

**When to change** — Change it when Cursor ships a model that fixes your codebase better, or to cut cost per run.

### Cursor fallback model

<a id="integrations-cursor-cloud-fallback-model"></a>

`integrations.cursor_cloud.fallback_model`

**Summary** — The model for one more try when "Ask for changes" fails on Cursor with no message.

**How it works** — Only a Cursor run that ended in an error, with no message and no new commit, is tried again, once, on this model. The try counts against the daily limits. When this is empty, the last-round model from the review settings is used; with neither, or when it is the same model, the fix says it needs you.

**Default** — `none`

**Where it lives** — table `project_settings.cursor_fallback_model` · endpoint `PUT /v1/admin/integrations/platform/cursor_cloud` · read by `review-followup edge function`

**When to change** — Set it to a model from another vendor, so one vendor having a bad day does not stop your changes.

### Cursor auto-create PRs

<a id="integrations-cursor-cloud-auto-create-pr"></a>

`integrations.cursor_cloud.auto_create_pr`

**Summary** — Whether a Cursor agent run opens a draft PR by itself when it finishes.

**How it works** — Only skill-pipeline steps sent to Cursor read this setting. Fixes started from a report always ask Cursor to open the PR, because Mushi Mushi tracks the fix through that PR.

**Default** — `true`

**Where it lives** — table `project_settings.cursor_auto_create_pr` · endpoint `PUT /v1/admin/integrations/platform/cursor_cloud` · read by `api edge function (skill pipeline steps, via _shared/plugins.ts)`

**When to change** — Turn it off if you want to review a skill-pipeline step’s branch before any PR exists.

### Claude Code agent: Anthropic API key

<a id="integrations-claude-code-agent-api-key"></a>

`integrations.claude_code_agent.api_key`

**Summary** — Anthropic key Mushi Mushi uses only to check that the Claude Code agent integration is healthy.

**How it works** — Stored in Vault. The integration health probe calls the Anthropic models list with it (no tokens used). The fix itself runs in your repo’s GitHub Actions workflow with the `ANTHROPIC_API_KEY` secret you add there; Mushi Mushi never sends this key to GitHub.

**Default** — `unset`

**Where it lives** — table `project_settings.claude_api_key_ref (Vault)` · endpoint `PUT /v1/admin/integrations/platform/claude_code_agent` · read by `integration-health-probe edge function`

**When to change** — Rotate it together with the `ANTHROPIC_API_KEY` secret in your repo, so the health check tests the key the workflow uses.

### Claude Code agent: workflow event

<a id="integrations-claude-code-agent-workflow-event"></a>

`integrations.claude_code_agent.workflow_event`

**Summary** — The `repository_dispatch` event type your mushi-claude-fix workflow listens for.

**How it works** — The setup checklist on the card writes this value into the workflow YAML it hands you (`on.repository_dispatch.types`). Anything that is not a plain identifier falls back to `mushi_claude_fix`.

**Default** — `mushi_claude_fix`

**Where it lives** — table `project_settings.claude_workflow_event` · endpoint `PUT /v1/admin/integrations/platform/claude_code_agent` · read by `api edge function (GET /v1/admin/integrations/claude-code-agent/setup)`

**When to change** — Change it only if the default event name clashes with another workflow, then copy the regenerated YAML into your repo.

### Jira base URL

<a id="integrations-routing-jira-base-url"></a>

`integrations.routing.jira.base_url`

**Summary** — Your Atlassian Cloud or Server base URL — issues and links resolve relative to this.

**How it works** — Used to build issue URLs (`{baseUrl}/browse/{key}`) and as the API host for create/update calls. Cloud URLs typically end in `.atlassian.net`.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.baseUrl (integration_type = jira)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Update if Atlassian migrates your tenant or you self-host Jira behind a new domain.

### Jira user email

<a id="integrations-routing-jira-email"></a>

`integrations.routing.jira.email`

**Summary** — Atlassian account email that owns the API token below — Jira pairs them as basic auth.

**How it works** — Sent as the username for every Jira request. Pair with the API token in the next field.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.email (integration_type = jira)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Set this to a service account, not a real human — service accounts survive offboarding.

### Jira API token

<a id="integrations-routing-jira-api-token"></a>

`integrations.routing.jira.api_token`

**Summary** — Atlassian API token paired with the email above for basic auth.

**How it works** — Stored in Supabase Vault; the routing row keeps only a reference, and the console shows that a token is set. Create at id.atlassian.com → Security → API tokens.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.apiToken (integration_type = jira, Vault)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Rotate quarterly. Re-issue immediately if the owning email changes.

### Jira project key

<a id="integrations-routing-jira-project-key"></a>

`integrations.routing.jira.project_key`

**Summary** — Short uppercase code that prefixes every issue in the target project (e.g. `BUG`, `MUSHI`).

**How it works** — Used in the `POST /rest/api/3/issue` payload as `fields.project.key`. The created issues get keys like `BUG-123`. Wrong key → Jira rejects the create call.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.projectKey (integration_type = jira)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`

**When to change** — Change to route to a different Jira project — typically when the support team owns a new tracker.

### Linear API key

<a id="integrations-routing-linear-api-key"></a>

`integrations.routing.linear.api_key`

**Summary** — Personal API key used to mirror reports as Linear issues.

**How it works** — Sent as the `Authorization` header on every Linear GraphQL call. Stored in Supabase Vault; the routing row keeps only a reference, and the console shows that a token is set. Generate at Linear → Settings → API → Personal API keys.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.apiKey (integration_type = linear, Vault)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`

**When to change** — Rotate when the issuing user changes role. Linear keys don't auto-expire, so quarterly review is wise.

### Linear team ID

<a id="integrations-routing-linear-team-id"></a>

`integrations.routing.linear.team_id`

**Summary** — UUID of the Linear team that should receive mirrored issues.

**How it works** — Used as the `teamId` argument on `issueCreate`. Find it in Linear → Settings → API → "Find your team ID".

**Default** — `unset`

**Where it lives** — table `project_integrations.config.teamId (integration_type = linear)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`

**When to change** — Update when re-routing to a different team — e.g. moving from Triage to Engineering once the team grows.

### GitHub Issues PAT

<a id="integrations-routing-github-issues-token"></a>

`integrations.routing.github_issues.token`

**Summary** — Fine-grained PAT with `Issues:write` on the public-tracker repo.

**How it works** — Distinct from the auto-fix repo PAT — this one targets the tracker repo (often public), not the code repo. Stored in Supabase Vault; the routing row keeps only a reference, and the console shows that a token is set.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.token (integration_type = github, Vault)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Use when you want a public-facing changelog of reviewed bugs without exposing your code repo.

### GitHub Issues owner

<a id="integrations-routing-github-issues-owner"></a>

`integrations.routing.github_issues.owner`

**Summary** — Org or user that owns the issue-tracker repo (the bit before the slash in `owner/repo`).

**How it works** — Concatenated into the GitHub API path: `/repos/{owner}/{repo}/issues`.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.owner (integration_type = github)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Change when the tracker repo moves under a new org — typically during company rebranding.

### GitHub Issues repo

<a id="integrations-routing-github-issues-repo"></a>

`integrations.routing.github_issues.repo`

**Summary** — Repository name (no owner prefix) that issues are filed under.

**How it works** — Concatenated with the owner above into the API path. Case-sensitive on the GitHub API side.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.repo (integration_type = github)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Update when archiving and replacing the tracker — Mushi Mushi follows the new repo as soon as you save.

### PagerDuty routing key

<a id="integrations-routing-pagerduty-routing-key"></a>

`integrations.routing.pagerduty.routing_key`

**Summary** — 32-character integration key for PagerDuty Events API v2 — pages on-call when severity = critical.

**How it works** — Mushi Mushi POSTs a v2 event payload with `event_action=trigger` and a fingerprint built from the report cluster id, so duplicate criticals dedupe instead of paging twice. Auto-resolves the incident when the linked report closes.

**Default** — `unset`

**Where it lives** — table `project_integrations.config.routingKey (integration_type = pagerduty, Vault)` · endpoint `POST /v1/admin/integrations` · read by `classify-report edge function (files the issue)`, `api edge function (POST /v1/admin/integrations/sync/:reportId; closes the issue when the report resolves)`, `integration-health-probe edge function`

**When to change** — Set this once you have a real on-call rotation. Don't use a personal key — use a service-level integration key.

## Storage (BYO)

<a id="storage-byo-"></a>

### Storage provider

<a id="storage-provider"></a>

`storage.provider`

**Summary** — Which object-storage backend hosts user-uploaded artifacts (screenshots, recordings, attachments).

**How it works** — Switches the storage adapter used for new uploads — supabase (default, lives in Supabase Storage), s3 (any S3-compatible host), gcs (Google Cloud Storage), or r2 (Cloudflare R2). Existing artifacts stay where they were written; only new traffic moves.

**Default** — `supabase`

**Where it lives** — table `project_storage_settings.provider` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function: every upload and download)`

**When to change** — Switch to your own bucket once you cross the Supabase Storage egress free tier, or when compliance asks you to keep artifacts inside your own VPC.

### Bucket

<a id="storage-bucket"></a>

`storage.bucket`

**Summary** — Name of the bucket the storage adapter writes artifacts into.

**How it works** — Must already exist on the chosen provider — Mushi Mushi never creates buckets implicitly (avoids accidental data scattering across regions). The IAM identity behind the credentials below needs `s3:PutObject` / `s3:GetObject` (or the equivalent) on this bucket.

**Default** — `unset`

**Where it lives** — table `project_storage_settings.bucket` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Set once when wiring BYO storage. Migrate to a new bucket only with a backfill plan — old links keep pointing at the old one.

### Region

<a id="storage-region"></a>

`storage.region`

**Summary** — Geographic region of the bucket — used to sign requests and to build the default S3 endpoint.

**How it works** — For S3, the region is part of the URL signing process; mismatch → SignatureDoesNotMatch. With no endpoint set, the adapter builds `https://s3.<region>.amazonaws.com` (us-east-1 when empty). It is not compared with the project’s data residency region.

**Default** — `unset`

**Where it lives** — table `project_storage_settings.region` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Set the region your bucket actually lives in. Don't guess — write failures from a wrong region are silent until the user can't open their screenshot.

### Endpoint

<a id="storage-endpoint"></a>

`storage.endpoint`

**Summary** — Full URL of the storage API endpoint — only needed for non-AWS S3-compatible providers.

**How it works** — Leave blank for AWS S3 (the SDK builds the URL from region). Set explicitly for R2 (`https://<account>.r2.cloudflarestorage.com`), Backblaze B2, MinIO, or any other S3-compatible host.

**Default** — `empty (provider default)`

**Where it lives** — table `project_storage_settings.endpoint` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Set once when pointing at a non-AWS S3 host. Update if your provider migrates accounts to a new endpoint shape.

### Path prefix

<a id="storage-path-prefix"></a>

`storage.path_prefix`

**Summary** — String prepended to every key the storage adapter writes — segments artifacts inside a shared bucket.

**How it works** — A trailing slash is added if missing. Useful when one bucket hosts multiple Mushi Mushi projects or coexists with other apps — set to `mushi/prod/` so your tooling can audit just the Mushi Mushi paths without confusing them with neighbours.

**Default** — `empty (writes to bucket root)`

**Where it lives** — table `project_storage_settings.path_prefix` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Set when sharing a bucket. Don't change after writes have started — old keys stay where they were.

### Signed URL TTL (seconds)

<a id="storage-signed-url-ttl-secs"></a>

`storage.signed_url_ttl_secs`

**Summary** — Lifetime of presigned download URLs handed out to admin users for screenshots and recordings.

**How it works** — Every download in the admin (e.g. preview a screenshot, replay a session recording) is gated by a fresh presigned URL. Lower = tighter security (links expire fast); higher = friendlier UX (a copied link still works in a Slack thread an hour later).

**Default** — `3600 (1 hour)` · range `60 – 604800 (7 days)`

**Recommended** — `3600 (1 hour) or less`. A signed link works for anyone who holds it until it expires, so keep it as short as your viewers need. AWS caps console-made links at 12 hours and SDK-made ones at 7 days. Sources: [AWS: Presigned URLs (expiration, bearer tokens)](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) (read 2026-10-22).

**Where it lives** — table `project_storage_settings.signed_url_ttl_secs` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (every signed URL it mints)`

**When to change** — Drop to 5–15 minutes for high-sensitivity data. Bump up to a day if your team works asynchronously and copies links into long-running threads.

### Access key ID

<a id="storage-access-key-ref"></a>

`storage.access_key_ref`

**Summary** — The access-key half of your bucket credentials. Paste the key itself; Mushi Mushi stores it in Supabase Vault, never in plain text.

**How it works** — On Save the server stores the raw key in Vault under the project's own Vault name (mushi/storage/<project>/access_key) and keeps only that name. The storage adapter reads the secret when it signs a request. A saved key is never shown again; paste a new one to replace it.

**Default** — `unset`

**Where it lives** — table `project_storage_settings.access_key_vault_ref (Vault)` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Rotate quarterly, or immediately if the key may have leaked.

### Secret access key

<a id="storage-secret-key-ref"></a>

`storage.secret_key_ref`

**Summary** — The secret half of your bucket credentials. Paste it as your provider shows it.

**How it works** — Same Vault flow as the access key. Rotate the pair together — half-rotations leave the adapter unable to sign.

**Default** — `unset`

**Where it lives** — table `project_storage_settings.secret_key_vault_ref (Vault)` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Rotate alongside the access key. Never paste the raw value into an email or ticket.

### KMS key ID

<a id="storage-kms-key-id"></a>

`storage.kms_key_id`

**Summary** — Optional customer-managed KMS key used to encrypt artifacts at rest with SSE-KMS.

**How it works** — When set, every PutObject specifies `x-amz-server-side-encryption: aws:kms` with this key id. Without it, the bucket's default encryption applies (typically AES256).

**Default** — `empty (provider default encryption)`

**Where it lives** — table `project_storage_settings.kms_key_id` · endpoint `PUT /v1/admin/storage/:projectId` · read by `_shared/storage.ts adapter (api edge function)`

**When to change** — Set when compliance demands customer-managed encryption keys. Verify the IAM principal has `kms:Encrypt`/`kms:Decrypt` on the key ARN.

## Compliance

<a id="compliance"></a>

### Where data is stored

<a id="compliance-residency-region"></a>

`compliance.residency.region`

**Summary** — Mushi Mushi Cloud stores every project in Tokyo, Japan (AWS ap-northeast-1). A self-hosted instance stores data wherever you run it.

**How it works** — Mushi Mushi Cloud runs one database and one file store, both in Tokyo. Reports, screenshots, logs and model-call records all live there. Model providers and other subprocessors you enable may process data elsewhere; the privacy policy lists them. Earlier versions showed a per-project region pin (us / eu / jp); it changed no storage, so it is no longer offered.

**Default** — `Tokyo (Mushi Mushi Cloud)`

**Where it lives** — table `projects.data_residency_region` · endpoint `GET /v1/admin/residency` · read by `Compliance page (read only)`

**When to change** — There is nothing to change on Mushi Mushi Cloud. If your contract needs data in another region, self-host Mushi Mushi in that region.

**Learn more** — [Configuration reference](https://github.com/kensaurus/mushi-mushi/blob/master/docs/CONFIG_REFERENCE.md)

### Reports retention (days)

<a id="compliance-retention-reports-days"></a>

`compliance.retention.reports_days`

**Summary** — How long classified reports stay in the database before the retention sweeper deletes them.

**How it works** — Two nightly sweeps (the retention-sweep function at 03:00 UTC and the `mushi_apply_retention()` cron at 03:30 UTC) delete any report whose `created_at + reports_retention_days` is in the past, UNLESS `legal_hold` is true (in which case nothing is deleted regardless of age). Deletes are permanent; there is no soft-delete step.

**Default** — `365 (1 year)`

**Recommended** — `365`. A year covers regression checks on the same bug; storage limitation says keep personal data no longer than the purpose needs. Sources: [GDPR Article 5: data minimisation and storage limitation](https://gdpr-info.eu/art-5-gdpr/) (read 2026-10-22).

**Where it lives** — table `project_retention_policies.reports_retention_days` · endpoint `PUT /v1/admin/compliance/retention/{projectId}` · read by `retention-sweep edge function`, `mushi-soc2-retention-sweep cron (mushi_apply_retention)`, `soc2-evidence edge function`

**When to change** — Lower to 90 for GDPR-tight projects. Raise to 730+ for regulated industries that need multi-year audit history.

### Audit log retention (days)

<a id="compliance-retention-audit-days"></a>

`compliance.retention.audit_days`

**Summary** — How long admin-action audit logs (who saw / changed / deleted what) are retained.

**How it works** — Independent of the reports retention. The nightly `mushi_apply_retention()` cron deletes `audit_logs` rows older than this window unless the project is on legal hold. Most regulators want 1–7 years of audit even on 90-day data.

**Default** — `730 (2 years)`

**Recommended** — `730 (never below 365)`. Audit trails are what an incident review and an assessor read. PCI DSS 10.5.1 asks for at least 12 months of history with the last 3 months immediately available. Sources: [AWS PCI DSS maturity model: requirement 10.5.1](https://pci-maturitymodel.security.aws.dev/en/recommendation/r10.2/) (read 2026-10-22).

**Where it lives** — table `project_retention_policies.audit_retention_days` · endpoint `PUT /v1/admin/compliance/retention/{projectId}` · read by `mushi-soc2-retention-sweep cron (mushi_apply_retention)`, `soc2-evidence edge function`

**When to change** — Match your strictest regulatory ask (SOC 2 typically asks for 1y; HIPAA 6y; J-SOX 7y).

### BYOK audit retention (days)

<a id="compliance-retention-attachments-days"></a>

`compliance.retention.attachments_days`

**Summary** — How long the log of AI-key changes (keys added, rotated, tested, removed) is kept.

**How it works** — The nightly `mushi_apply_retention()` cron deletes `byok_audit_log` rows older than this window unless the project is on legal hold. The keys themselves live in Vault and are not affected.

**Default** — `365 (1 year)`

**Recommended** — `365 (never below)`. This is a security audit log of AI-key changes, the trail an incident review reads. PCI DSS 10.5.1 asks for at least 12 months of audit history with the last 3 months immediately available. Sources: [AWS PCI DSS maturity model: requirement 10.5.1](https://pci-maturitymodel.security.aws.dev/en/recommendation/r10.2/) (read 2026-10-22).

**Where it lives** — table `project_retention_policies.byok_audit_retention_days` · endpoint `PUT /v1/admin/compliance/retention/{projectId}` · read by `mushi-soc2-retention-sweep cron (mushi_apply_retention)`

**When to change** — Keep it at least as long as your audit log retention, so you can still show who changed an AI key during an audit window.

### LLM traces retention (days)

<a id="compliance-retention-events-days"></a>

`compliance.retention.events_days`

**Summary** — How long LLM call records are kept. The nightly sweep deletes older ones, never fewer than 35 days.

**How it works** — The nightly retention-sweep deletes this project’s LLM call records (llm_invocations) older than this many days, once a retention policy is saved for the project. Projects with no saved policy keep their records. At least 35 days are always kept, because the AI budget, the auto-fix spend limit and billing read the last 30 days of these records. A legal hold stops the deletes.

**Default** — `90`

**Recommended** — `90`. LLM call records hold prompts built from bug reports, which can include personal data. Storage limitation favours the shortest window your cost and quality reviews need. Sources: [GDPR Article 5: data minimisation and storage limitation](https://gdpr-info.eu/art-5-gdpr/) (read 2026-10-22).

**Where it lives** — table `project_retention_policies.llm_traces_retention_days` · endpoint `PUT /v1/admin/compliance/retention/{projectId}` · read by `retention-sweep edge function`

**When to change** — Match what your privacy policy says about AI processing logs. Lowering it deletes older records at the next nightly sweep (03:00 UTC), and they cannot be restored.

### Legal hold

<a id="compliance-legal-hold"></a>

`compliance.legal_hold`

**Summary** — Keeps everything of this app: no retention sweep, no erasure, and the app cannot be deleted. For a legal claim or an inquiry.

**How it works** — A hold needs a reason and a review date at most 6 months away. While it is on, both retention sweeps skip the app, erasure requests wait (they show as "waiting: legal hold" under Data requests), and deleting the app is refused. An owner or admin can still erase one person, with a typed reason that goes into the audit log. AI runs and notifications on its reports continue. Placing and lifting the hold are audit-logged.

**Default** — `off`

**Where it lives** — table `project_retention_policies.legal_hold` · endpoint `PUT /v1/admin/compliance/retention/{projectId}` · read by `retention-sweep edge function`, `mushi-soc2-retention-sweep cron (mushi_apply_retention)`, `soc2-evidence edge function`

**When to change** — Flip ON the moment counsel hands you a hold notice. Flip OFF only after counsel confirms the hold is released — leaving it on indefinitely defeats GDPR/CCPA right-to-be-forgotten.

### DSAR subject email

<a id="compliance-dsar-subject-email"></a>

`compliance.dsar.subject_email`

**Summary** — Email address of the data subject who asked for access, export, deletion or correction of their data.

**How it works** — Submitting records a DSAR (Data Subject Access Request) with this email and the request type (access, export, deletion or rectification), status `pending`, and writes an audit log entry. Mushi Mushi does not search, export or delete anything for you: your team fulfils the request, then marks it in progress, completed (with an evidence link) or rejected. The SOC 2 evidence check fails while any request stays pending for more than 30 days.

**Default** — `unset`

**Where it lives** — table `data_subject_requests.subject_email` · endpoint `POST /v1/admin/compliance/dsars` · read by `api edge function (GET /v1/admin/compliance/dsars, PATCH …/dsars/:id)`, `soc2-evidence edge function (DSAR fulfilment lag control: reads the request status, not the email)`

**When to change** — Fill in only when recording a real DSAR. Each submission creates an auditable request — don't test on real customer emails.

## SSO

<a id="sso"></a>

### SSO provider type

<a id="sso-provider-type"></a>

`sso.provider_type`

**Summary** — Which federation protocol the IdP speaks — `saml` (self-service) or `oidc` (audit-only — manual setup required).

**How it works** — Decides how the config is registered. SAML is fully self-service: Mushi Mushi calls the Supabase Auth (GoTrue) Admin API to register the provider and stores the ACS URL + Entity ID it returns. Supabase Auth then handles the SAML sign-in itself; Mushi Mushi has no SSO callback of its own. OIDC is stored for audit but Mushi Mushi cannot auto-register it (GoTrue's Admin API does not yet expose an OIDC endpoint); selecting it returns HTTP 202 with `status: 'manual_required'` so you can quote the config id in a Supabase support ticket.

**Default** — `saml`

**Where it lives** — table `enterprise_sso_configs.provider_type` · endpoint `POST /v1/admin/sso` · read by `api edge function (POST /v1/admin/sso → Supabase Auth Admin API)`, `api edge function (GET /v1/admin/sso)`

**When to change** — Pick what your IdP actually serves. Don't pick OIDC yet — the gate exists for safety, not capacity.

### IdP metadata URL

<a id="sso-metadata-url"></a>

`sso.metadata_url`

**Summary** — URL of the IdP's SAML metadata (certificates, endpoints, assertion shape).

**How it works** — Mushi Mushi passes it to the Supabase Auth Admin API when it registers the SAML provider; Supabase Auth fetches and parses the metadata. Mushi Mushi keeps the URL on the config row for display and audit. SAML needs either this URL or pasted metadata XML.

**Default** — `unset`

**Where it lives** — table `enterprise_sso_configs.metadata_url` · endpoint `POST /v1/admin/sso` · read by `api edge function (POST /v1/admin/sso → Supabase Auth Admin API)`, `api edge function (GET /v1/admin/sso)`

**When to change** — Update when migrating IdPs (Okta → Entra, etc.). Verify the new metadata URL is reachable from your Mushi Mushi region before flipping.

### Entity ID

<a id="sso-entity-id"></a>

`sso.entity_id`

**Summary** — Unique identifier for this Mushi Mushi project as seen by the IdP — also called the audience.

**How it works** — For SAML, Mushi Mushi replaces what you type with the Entity ID Supabase Auth reports after registering the provider; that is the value to enter as the audience in your IdP. For OIDC the column holds the client ID. Mushi Mushi only displays it; Supabase Auth checks assertions.

**Default** — `unset`

**Where it lives** — table `enterprise_sso_configs.entity_id` · endpoint `POST /v1/admin/sso` · read by `api edge function (GET /v1/admin/sso)`

**When to change** — Set once during provisioning. Match exactly what the IdP's app config has for "Audience URI".

### SSO email domains

<a id="sso-allowed-domains"></a>

`sso.allowed_domains`

**Summary** — Comma-separated email domains routed to this SSO provider (`acme.com, acme.co.jp`).

**How it works** — Sent to the Supabase Auth Admin API with the SAML provider, so Supabase Auth can pick this provider when an SSO sign-in starts from one of these email domains. The Mushi Mushi console sign-in page does not offer SSO sign-in by domain yet, and there is no "SSO required" switch.

**Default** — `unset`

**Where it lives** — table `enterprise_sso_configs.domains (text[])` · endpoint `POST /v1/admin/sso` · read by `api edge function (POST /v1/admin/sso → Supabase Auth Admin API)`, `api edge function (GET /v1/admin/sso)`

**When to change** — Add a domain the day before that company's users start onboarding. Remove a domain immediately on contract end so old emails can't still SSO in.

## Prompt Lab

<a id="prompt-lab"></a>

### Pipeline stage

<a id="prompt-lab-stage"></a>

`prompt-lab.stage`

**Summary** — Picks which AI step you're editing prompts for — fast-filter, classifier, fix-worker, or judge.

**How it works** — Each stage has its own active prompt id. Switching tabs scopes every action below (create new version, set traffic split, replay) to that stage's prompts only — they don't cross-pollinate.

**Default** — `classifier (most-used)`

**Where it lives** — table `prompt_versions.stage` · endpoint `POST /v1/admin/prompt-lab/prompts` · read by `_shared/prompt-ab.ts (fast-filter, classify-report, fix-worker, judge-batch and other LLM stages)`

**When to change** — Pick the stage you're iterating on. Most teams start with classifier — it has the largest impact per token.

### Traffic percentage

<a id="prompt-lab-traffic-percentage"></a>

`prompt-lab.traffic_percentage`

**Summary** — Share of production traffic that gets this prompt version — 0% to 100%.

**How it works** — A weighted random pick (`prompt-ab.ts`) routes each request to a prompt version based on its `traffic_percentage`. The percentages should sum to 100 across active versions of a stage; the helper normalises if they don't. Live changes apply within seconds — no deploy required.

**Default** — `0% on new versions`

**Recommended** — `5% first, then raise`. Canary a new prompt on a small share of traffic and compare before raising it. The Google SRE Workbook works through a 5% canary population as its example. Sources: [Google SRE Workbook: Canarying releases](https://sre.google/workbook/canarying-releases/) (read 2026-10-22).

**Where it lives** — table `prompt_versions.traffic_percentage` · endpoint `POST /v1/admin/prompt-lab/prompts` · read by `_shared/prompt-ab.ts (fast-filter, classify-report, fix-worker, judge-batch and other LLM stages)`

**When to change** — Start a new version at 5%, watch the eval scores for 24h, then ramp 25→50→100. Don't flip 0→100 — you lose the ability to A/B against the previous champion.

**Learn more** — [Architecture overview](https://kensaur.us/mushi-mushi/docs/concepts/architecture)

### Prompt body

<a id="prompt-lab-prompt-body"></a>

`prompt-lab.prompt_body`

**Summary** — The system + user templates the LLM sees, with named slots for runtime variables.

**How it works** — Slots like `{report_text}` and `{recent_events}` get substituted at call time. The body is versioned — saving creates a new `prompt_versions` row, never overwrites an existing one. The previous version stays at its current traffic split until you move it.

**Default** — `shipped baseline (varies by stage)`

**Where it lives** — table `prompt_versions.prompt_template` · endpoint `POST /v1/admin/prompt-lab/prompts` · read by `fast-filter edge function`, `classify-report edge function`, `fix-worker edge function`, `judge-batch edge function`

**When to change** — When eval scores plateau or a new model rewards different prompting style. Tag every change with what you tried, so the changelog is honest.

### Synthetic case count

<a id="prompt-lab-synthetic-count"></a>

`prompt-lab.synthetic_count`

**Summary** — How many synthetic test cases to generate when seeding evals for a new prompt version.

**How it works** — Higher count = more statistical power on eval scores, but also more LLM spend (each case runs both the prompt and the judge). 25 is enough to spot regressions; 100+ is needed to detect <5% delta with confidence.

**Default** — `25` · range `5 – 200`

**Where it lives** — endpoint `POST /v1/admin/synthetic` · read by `generate-synthetic edge function`

**When to change** — Bump to 100 when a regression is suspected and you need confidence; drop to 10 for quick smoke tests during iteration.

## Marketplace plugins

<a id="marketplace-plugins"></a>

### Plugin webhook URL

<a id="marketplace-plugin-webhook-url"></a>

`marketplace.plugin_webhook_url`

**Summary** — Where Mushi Mushi POSTs subscribed plugin events — your endpoint receives them.

**How it works** — Every subscribed event fires a signed JSON POST against this URL (public https only). A failed delivery is retried by a per-minute cron, up to 5 attempts in all, with exponential backoff starting at 30 seconds; after the last one the plugin’s last delivery status turns to `error` and the operator is alerted.

**Default** — `unset (plugin disabled)`

**Where it lives** — table `project_plugins.webhook_url` · endpoint `POST /v1/admin/plugins` · read by `_shared/plugins.ts dispatchPluginEvent (api, classify-report, fix-worker, judge-batch, qa-story-runner, status-reconciler, webhooks-linear)`, `plugin-dispatch-retry edge function`

**When to change** — Set when wiring a plugin. Update when your plugin host migrates — the dispatcher honours the new URL on the next event.

### Plugin signing secret

<a id="marketplace-plugin-signing-secret"></a>

`marketplace.plugin_signing_secret`

**Summary** — HMAC secret your plugin verifies on every inbound event so it can trust the payload.

**How it works** — The API requires a secret whenever a webhook URL is set and stores it in Vault; the console pre-fills the field with a random 64-character hex value you can copy or replace. Mushi Mushi signs every event with `X-Mushi-Signature: t=<ms>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` and also sends Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`). Your plugin recomputes the HMAC with this secret; mismatch = drop the event.

**Default** — `random value pre-filled by the console (the API requires one; it never generates it)`

**Where it lives** — table `project_plugins.webhook_secret_vault_ref (Vault)` · endpoint `POST /v1/admin/plugins` · read by `_shared/plugins.ts dispatchPluginEvent (api, classify-report, fix-worker, judge-batch, qa-story-runner, status-reconciler, webhooks-linear)`, `plugin-dispatch-retry edge function`

**When to change** — Rotate when the plugin owner changes hands by installing the plugin again with a new secret (editing the plugin never changes it). Always update both ends in lockstep — no overlap window.

### Subscribed events

<a id="marketplace-subscribed-events"></a>

`marketplace.subscribed_events`

**Summary** — List of event types your plugin wants to receive (`report.created`, `report.classified`, `fix.opened`, etc.).

**How it works** — The dispatcher emits to your URL only for events on this list (or every event when the list contains `*`). An empty list also means every event. Keep the list minimal; each event is a webhook delivery your endpoint has to handle.

**Default** — `empty (plugin receives every event)`

**Where it lives** — table `project_plugins.subscribed_events (text[])` · endpoint `POST /v1/admin/plugins` · read by `_shared/plugins.ts dispatchPluginEvent (api, classify-report, fix-worker, judge-batch, qa-story-runner, status-reconciler, webhooks-linear)`

**When to change** — Subscribe only to events your plugin actually reacts to. Adding/removing is instant — no plugin restart required.

## Anti-gaming

<a id="anti-gaming"></a>

### Anti-gaming filter

<a id="anti-gaming-flagged-filter"></a>

`anti-gaming.flagged_filter`

**Summary** — Show only flagged reports, only clean ones, or both — scopes the table without losing your sort state.

**How it works** — Drives the `?flagged=true|false` query param on the reports listing. Pure UI filter — doesn't change underlying data, doesn't mark anything reviewed.

**Default** — `all`

**When to change** — Switch to "flagged only" when investigating a suspected attack pattern. Switch back when you're reviewing the regular bug queue.

### Aggregate identical reports

<a id="anti-gaming-aggregate-identical"></a>

`anti-gaming.aggregate_identical`

**Summary** — Collapses runs of byte-identical reports into a single grouped row with an occurrence count.

**How it works** — When on, the table group-bys on `content_hash` and shows one row per unique payload. Useful when one bot or one bug retries the same submission thousands of times — the grouping makes the actual diversity visible.

**Default** — `on`

**When to change** — Turn off when you need to see the timing distribution of a flood (the per-row timestamps tell you about cadence, the grouped view doesn't).

### Flag reason

<a id="anti-gaming-flag-reason"></a>

`anti-gaming.flag_reason`

**Summary** — Free-text note attached to a flag — explains *why* this report tripped the human reviewer.

**How it works** — Persisted on the flagged reporter device (the fingerprint row, not the report) and logged as a `manual_flag` event in `anti_gaming_events`. The next reviewer (or the LLM, if you wire it through Prompt Lab) can read this when deciding whether the flag still applies.

**Default** — `empty`

**Where it lives** — table `reporter_devices.flag_reason` · endpoint `POST /v1/admin/anti-gaming/devices/:id/flag` · read by `api edge function (GET /v1/admin/anti-gaming/devices)`, `_shared/anti-gaming.ts (report ingest keeps the reason when it updates the device)`

**When to change** — Always fill it in — "flagged with no reason" is the ticket the next person on rotation can't review.

## Notifications

<a id="notifications"></a>

### Show filter

<a id="notifications-show-filter"></a>

`notifications.show_filter`

**Summary** — Picks which notifications appear in the list — `all`, `unread only`, or per-category.

**How it works** — Pure UI filter. Doesn't mark anything as read; doesn't mute future notifications. Persists in the URL so a deep link to "unread severities high+" survives a reload.

**Default** — `unread`

**When to change** — Stay on `unread` for daily review. Flip to `all` when looking for a specific notification you saw last week.

### Type filter

<a id="notifications-type-filter"></a>

`notifications.type_filter`

**Summary** — Filter the list to a single notification type (severity escalation, autofix opened, plugin error, etc.).

**How it works** — Reads `?type=` from the URL. Multi-select isn't supported — pick one type at a time.

**Default** — `all types`

**When to change** — Use when chasing one class of notification (e.g. all "autofix opened") — keeps your inbox legible while you bulk-review.

## Intelligence

<a id="intelligence"></a>

### Benchmarking opt-in

<a id="intelligence-benchmarking-optin"></a>

`intelligence.benchmarking_optin`

**Summary** — When ON, your project contributes anonymised aggregate metrics to cross-customer benchmarks (which then power the Intelligence page comparisons).

**How it works** — The intelligence helper inspects this flag before including a project in a percentile bucket. OFF = your data is never in the buckets, AND you don't see the bucketed share — the Intelligence page falls back to your own historical data.

**Default** — `off`

**Where it lives** — table `project_settings.benchmarking_optin` · endpoint `PUT /v1/admin/settings/benchmarking` · read by `intelligence-report edge function (via _shared/intelligence.ts)`

**When to change** — Turn on if you want "you vs the median customer" comparisons. Keep off for projects under strict NDAs — even anonymised aggregates leak shape information.

## Billing

<a id="billing"></a>

### Plan

<a id="billing-plan"></a>

`billing.plan`

**Summary** — The team's plan — sets the apps, seats, diagnoses a month (shared by every app in the team) and feature gates.

**How it works** — A plan belongs to the team, not to one app: buying it from any app's card covers every app in the team. Plan changes go through Stripe Checkout and Change plan; Mushi Mushi mirrors the new plan back via webhook onto the subscription and organizations.plan_id. Changes take effect immediately and are pro-rated.

**Default** — `free`

**Where it lives** — table `billing_subscriptions.plan_id` · endpoint `(Stripe webhook → stripe-webhooks edge function)` · read by `_shared/org-billing.ts (the one team plan resolver)`, `_shared/entitlements.ts requireFeature (api feature gates)`, `_shared/quota.ts (api report ingest, classify-report quota gate)`

**When to change** — Upgrade when you're consistently hitting the cap on the dashboard. Downgrade only after one full month under the next-tier-down's cap.

### Monthly spend cap

<a id="billing-spend-cap"></a>

`billing.spend_cap`

**Summary** — Hard USD ceiling on overage charges. When projected spend hits the cap, new diagnoses pause gracefully — no surprise invoice.

**How it works** — Stored on the team's subscription (billing_subscriptions.monthly_spend_cap_usd_override) and enforced in classify-report before Stage-2 runs, on the team's pooled overage. Setting it on any app's card caps the whole team. Overrides the plan default (Builder $50, Studio $200). Clear the field to revert to the plan default.

**Default** — `plan default`

**Where it lives** — table `billing_subscriptions.monthly_spend_cap_usd_override` · endpoint `PUT /v1/admin/billing/spend-cap` · read by `classify-report quota gate`, `usage-alerts email copy`

**When to change** — Set before a launch or marketing spike. Lower the cap if you want a hard stop; raise it only when you have budget headroom.

### Usage alert email

<a id="billing-alert-email"></a>

`billing.alert_email`

**Summary** — Inbox that receives 50%, 80%, and 100% diagnosis quota alerts for this project.

**How it works** — Stored on project_settings.alert_email. The usage-alerts cron sends at most one email per threshold per billing month. Leave blank to use the project owner email.

**Default** — `project owner email`

**Where it lives** — table `project_settings.alert_email` · endpoint `PUT /v1/admin/billing/alert-email` · read by `usage-alerts edge function`

**When to change** — Point at a shared ops inbox (e.g. billing@example.com) when the owner email is a personal Gmail.

### Support subject

<a id="billing-support-subject"></a>

`billing.support_subject`

**Summary** — One-line summary of your support request — the title of the ticket the Mushi Mushi team sees.

**How it works** — The contact route (`POST /v1/support/contact` on the api edge function) saves a row in `support_tickets` and posts the subject and the start of the body to the Mushi Mushi operators’ Slack or Discord alert channel. You can send at most 5 tickets an hour. Keep it specific (`"Refund for May overage — invoice 1234"`) so support doesn't bounce it back asking for clarification.

**Default** — `empty` · range `3 – 200 characters`

**Where it lives** — table `support_tickets.subject` · endpoint `POST /v1/support/contact` · read by `api edge function (POST /v1/support/contact → operator Slack/Discord alert)`

**When to change** — Always fill before submitting. The route rejects a subject shorter than 3 or longer than 200 characters with a 400.

### Support category

<a id="billing-support-category"></a>

`billing.support_category`

**Summary** — What your support ticket is about — billing, bug, feature request, or other.

**How it works** — Saved on the ticket and shown in the operator alert (and in the audit log when you pick an app), so the right person picks it up. Any value other than billing, bug, feature or other is saved as `other`. Wrong category just means a slower first response, not a lost ticket.

**Default** — `billing`

**Where it lives** — table `support_tickets.category` · endpoint `POST /v1/support/contact` · read by `api edge function (POST /v1/support/contact → operator Slack/Discord alert)`

**When to change** — Always pick the closest match. Use `other` only when nothing else fits.

### Support body

<a id="billing-support-body"></a>

`billing.support_body`

**Summary** — The full text of your support request — paste invoice numbers, screenshots, anything that helps the responder.

**How it works** — Saved as the ticket body, exactly as typed; the operator alert shows the first 800 characters. The route rejects a body shorter than 10 or longer than 5,000 characters with a 400.

**Default** — `empty` · range `10 – 5,000 characters`

**Where it lives** — table `support_tickets.body` · endpoint `POST /v1/support/contact` · read by `api edge function (POST /v1/support/contact → operator Slack/Discord alert)`

**When to change** — Include the invoice id and the dollar amount you're asking about — billing tickets without specifics get bounced.

## Onboarding

<a id="onboarding"></a>

### Project name

<a id="onboarding-project-name"></a>

`onboarding.project_name`

**Summary** — Display name for your first project — visible in the active-project switcher and across the console.

**How it works** — Used for display only. The internal `project_id` is generated and immutable; you can rename freely without breaking SDK keys or webhook subscriptions.

**Default** — `unset`

**Where it lives** — table `projects.name` · endpoint `POST /v1/admin/projects` · read by `api edge function (GET /v1/admin/projects)`, `console ProjectSwitcher`

**When to change** — Set during onboarding. Rename later as your product naming firms up — no migration needed.

### First API key label

<a id="onboarding-first-key-label"></a>

`onboarding.first_key_label`

**Summary** — Human-readable label for the first API key — helps you find and revoke it later.

**How it works** — Saved on the `project_api_keys` row alongside the hash and scopes (trimmed, up to 64 characters). Pure metadata — the value isn't sent to the SDK, doesn't affect ingest behaviour.

**Default** — ``default` if blank (`mcp-readonly` / `mcp-readwrite` for MCP keys)`

**Where it lives** — table `project_api_keys.label` · endpoint `POST /v1/admin/projects/{id}/keys` · read by `api edge function (GET /v1/admin/projects, key list)`, `console Projects page key list`

**When to change** — Use a name that tells future-you what app or env this key belongs to — `"web-prod"`, `"native-staging"`, `"cursor-mcp-kenji"`.

## MCP install

<a id="mcp-install"></a>

### Snippet mode

<a id="mcp-snippet-mode"></a>

`mcp.snippet_mode`

**Summary** — Picks which install snippet you copy — `mcp.json` (Claude Desktop / Cursor) vs `.env.local` (custom MCP host).

**How it works** — Pure UI toggle. The first mode emits a `~/.cursor/mcp.json` block that registers the Mushi Mushi MCP server with stdio transport. The second emits an env-var preamble for hosts that read MCP config via env (some self-hosted Claude Desktop forks).

**Default** — `mcp.json`

**When to change** — Use `mcp.json` for off-the-shelf clients. Switch to `.env.local` only if your MCP host doesn't parse `mcp.json` natively.

## SDK install card

<a id="sdk-install-card"></a>

### Widget position

<a id="sdk-install-position"></a>

`sdk-install.position`

**Summary** — Which corner of the user's app the bug-capture trigger pins to — top-left, top-right, bottom-left, bottom-right.

**How it works** — Drives the live preview and the generated `Mushi.init({ widget: { position: '…' }})` call. The widget mounts in a shadow DOM, so the position is independent of the host app's CSS. If your app's code sets this, your code's value wins (ADR 0068).

**Default** — `bottom-right`

**When to change** — Pick the corner that doesn't collide with your existing chrome (chat bubbles usually live bottom-right, so move Mushi Mushi to bottom-left if so).

### Trigger mode

<a id="sdk-install-trigger-mode"></a>

`sdk-install.trigger_mode`

**Summary** — Controls whether Mushi Mushi injects its own launcher, pins a slim header banner, attaches to your button, or stays programmatic-only.

**How it works** — Five modes: `banner` (recommended) renders a slim 36 px strip pinned to the top or bottom of the viewport — less obtrusive than a FAB and never competes with bottom navigation. `auto` shows the stamp button on desktop and the edge tab on phones (768 px wide or less). `edge-tab` is a 22×48 px tab flush with the screen edge (44 px tap area) that visitors can drag along the edge. Both lift above fixed bottom bars, fade while the page scrolls, and offer "Hide the bug button for this visit" in the panel. `attach` hides the default button and binds to `attachToSelector`. `manual` / `hidden` render no launcher — call `Mushi.open()` programmatically. The banner's body padding is adjusted automatically on mount and removed on dismiss, sdk.hide(), route suppression, or destroy().

**Default** — `auto`

**When to change** — Use `banner` for beta apps and user-research builds — maximises discoverability with minimal layout intrusion. Use `attach` for mature production apps with a help menu. Use `edge-tab` to get the slim tab on desktop too. Use `manual` on regulated or fullscreen flows.

**Learn more** — [Trigger modes](https://kensaur.us/mushi-mushi/docs/concepts/trigger-modes)

### Banner launcher options

<a id="sdk-install-banner-config"></a>

`sdk-install.banner_config`

**Summary** — Customise the header-banner launcher: visual variant, position (top / bottom), announcement copy, and button labels.

**How it works** — Only applies when `trigger_mode` is `banner`. `variant`: `neon` = electric-lime dev/beta aesthetic; `brand` = vermillion editorial feel; `subtle` = hairline muted strip. `position`: `top` pushes the page down; `bottom` lifts content up. `bannerMessage` + `bannerLabel` switch the strip to the rich admin-console layout (pill + announcement line + flat text CTAs). The pill reads "Feedback" by default; `bannerLabel` changes it. Do not use "Beta" in a production App Store or Google Play build: it can get the app rejected (Apple guideline 2.2: beta testing belongs in TestFlight). `bugCta` / `featureCta` / `featureCtaLabel` let you relabel the buttons for your audience. Configure live in the console — the SDK picks up changes without re-init via the same runtime config pull that handles all other settings.

**Default** — `variant: brand · position: top · featureCta: true`

**Where it lives** — table `project_settings.sdk_banner_variant / sdk_banner_position / sdk_banner_message / sdk_banner_label / sdk_banner_bug_cta / sdk_banner_feature_cta` · endpoint `PATCH /v1/admin/settings` · read by `api edge function (GET /v1/sdk/config)`

**When to change** — Use `subtle` when the banner must blend into a polished production UI. Use `neon` for internal beta tools where high visibility matters. Switch `position` to `bottom` when your app has a sticky top header that would collide with the banner.

### Smart hide

<a id="sdk-install-smart-hide"></a>

`sdk-install.smart_hide`

**Summary** — Lets the launcher shrink, hide, or become an edge tab on mobile and while the user scrolls.

**How it works** — The SDK listens for scroll and viewport changes inside the host app and adjusts only the launcher, not the capture pipeline. Reports can still be opened programmatically while the trigger is hidden or shrunk.

**Default** — `off in 0.6; planned default after dogfood`

**When to change** — Enable on consumer apps where the report button competes with bottom navigation, media controls, chat bubbles, or primary checkout CTAs.

**Learn more** — [Trigger modes](https://kensaur.us/mushi-mushi/docs/concepts/trigger-modes)

### Widget theme

<a id="sdk-install-theme"></a>

`sdk-install.theme`

**Summary** — Light, dark, auto or inherit — auto follows the user's `prefers-color-scheme` media query, inherit follows your page's own dark/light class.

**How it works** — Auto re-evaluates on system theme change so the widget never goes white-on-white when the user toggles dark mode at night. Light/dark force the theme regardless of system preference. Inherit reads your page: a `dark`/`light` class or `data-theme` / `data-color-scheme` on <html>, else the page background. If your app's code sets this, your code's value wins (ADR 0068).

**Default** — `auto`

**When to change** — Force `light` or `dark` when your app explicitly ignores system preference (rare). Otherwise stay on auto for the best a11y default.

### Widget colour

<a id="sdk-install-accent"></a>

`sdk-install.accent`

**Summary** — The widget's brand colour: the Send button, focus rings and the launcher's underline. Auto matches your site.

**How it works** — Auto (the default) uses your site's `--mushi-accent` or `accent-color` when it finds one with enough contrast, else the widget's own. A custom colour is one hex code; Mushi Mushi picks black or white text for it, whichever reads better (never under 3:1), and installed SDKs pick it up at their next start, with no redeploy. Also settable with `mushi widget set --accent` or the MCP tool `set_widget_settings`. If your app's code sets this, your code's value wins (ADR 0068).

**Default** — `auto`

**When to change** — Set it when the widget should carry your brand colour and your site does not expose one through `--mushi-accent` or `accent-color`.

### Trigger text

<a id="sdk-install-trigger-text"></a>

`sdk-install.trigger_text`

**Summary** — Short label shown next to the bug-capture trigger button (or hidden if the button is icon-only).

**How it works** — Localise this for non-English audiences (e.g. `バグ報告` for Japanese). Empty string = icon-only mode, which saves space but loses the affordance for first-time users. If your app's code sets this, your code's value wins (ADR 0068).

**Default** — `Report`

**When to change** — Localise to your audience's language. Lengthen to "Report a bug" for novice users; shorten to "" for power users.

### Capture console

<a id="sdk-install-capture-console"></a>

`sdk-install.capture_console`

**Summary** — Attaches the most recent console logs (configurable depth) to every bug report.

**How it works** — A ring buffer wraps `console.log/warn/error` and keeps the last N entries. On report submit, the buffer is serialised and uploaded as part of the artifacts payload. No effect on production console behaviour — entries still print normally.

**Default** — `on`

**When to change** — Turn off in apps that log secrets to the console (rare and a smell). Keep on for everyday debugging.

### Capture network

<a id="sdk-install-capture-network"></a>

`sdk-install.capture_network`

**Summary** — Attaches the most recent fetch/XHR requests + responses to every bug report.

**How it works** — Hooks `fetch` and `XMLHttpRequest` to record method, URL, status, timing, and (optionally) bodies. Bodies are scrubbed of common secret patterns before upload, but the SDK errs on the side of NOT capturing bodies by default.

**Default** — `on (headers/timing only)`

**Recommended** — `on, headers and timing only`. Request and response bodies are where passwords, tokens and personal data travel. Sentry keeps bodies opt-in for the same reason. Sources: [Sentry: Session Replay privacy](https://docs.sentry.io/platforms/javascript/session-replay/privacy/) (read 2026-10-22).

**When to change** — Disable on apps with PII-laden API traffic (medical, financial). Enable bodies temporarily when investigating a hard-to-repro API bug.

### Capture performance

<a id="sdk-install-capture-performance"></a>

`sdk-install.capture_performance`

**Summary** — Attaches Web Vitals (LCP, INP, CLS) and recent `PerformanceObserver` entries to bug reports.

**How it works** — Subscribes to the standard `web-vitals` library hooks. Attached as a small JSON blob on the report — useful for "the page felt slow" reports the user can't describe more precisely.

**Default** — `on`

**When to change** — Keep on for consumer apps where perf matters. Turn off for internal tools where noise outweighs signal.

### Capture element picker

<a id="sdk-install-capture-element-picker"></a>

`sdk-install.capture_element_picker`

**Summary** — Lets the user click an on-page element while filing a report; the CSS selector is attached.

**How it works** — Adds a "Pick element" affordance to the in-widget form. On selection, the SDK computes a stable selector (id → data-test → class chain) and stamps it on the report payload.

**Default** — `on`

**When to change** — Turn off in apps where users describe bugs textually (forms, dashboards). Keep on for visually-rich apps where pointing > typing.

### Screenshot mode

<a id="sdk-install-screenshot-mode"></a>

`sdk-install.screenshot_mode`

**Summary** — When the SDK takes a screenshot on its own: when the reporter presses Send, when the report opens, or never. The reporter always sees it before it is sent.

**How it works** — `on-report` (the default) leaves the app's own `capture.screenshot` setting in charge; with none set, a screenshot is taken only when the reporter presses the camera button. An app set to `on-report` takes one when the reporter presses Send, shows it, and sends it on a second Send. `auto` takes one when the report opens. Every screenshot is previewed with Mark up (blur) and Remove, and a removed one is never taken again for that report. `off` turns screenshots off, including the camera button.

**Default** — `on-report`

**Recommended** — `on-report`. Capture a screenshot only when someone files a report, not continuously. Data minimisation: collect what the purpose needs. Sources: [GDPR Article 5: data minimisation and storage limitation](https://gdpr-info.eu/art-5-gdpr/) (read 2026-10-22).

**When to change** — Stay on `on-report` for most apps. Switch to `auto` for hard-to-repro intermittent bugs. Switch to `off` for HIPAA-style apps, or for pages where any screenshot is a privacy risk; to hide only parts of a page, mark them `data-private` instead.

### Screenshot privacy caption

<a id="sdk-install-screenshot-sensitive-hint"></a>

`sdk-install.screenshot_sensitive_hint`

**Summary** — A short "don't share sensitive information" caption shown under the screenshot preview before a reporter submits.

**How it works** — When on, the widget shows the preview the reporter is about to send plus a privacy caption so they can redact or drop it first. Leave the custom box empty to use the SDK's localized default copy, type your own to override it, or turn the caption off entirely. Surfaces as `widget.screenshotSensitiveHint` in GET /v1/sdk/config and is honored by both the web and React Native widgets.

**Default** — `on (default caption)`

**Recommended** — `on`. The caption reminds the reporter to remove anything private before sending, which keeps capture on for apps with sensitive screens. Sources: [GDPR Article 5: data minimisation and storage limitation](https://gdpr-info.eu/art-5-gdpr/) (read 2026-10-22).

**Where it lives** — table `project_settings.sdk_screenshot_sensitive_hint` · endpoint `PUT /v1/admin/projects/:id/sdk-config` · read by `api edge function (GET /v1/sdk/config)`, `@mushi-mushi/web widget (also shipped as mushi-mushi)`, `@mushi-mushi/react-native widget`

**When to change** — Keep on for any app that captures screenshots — it is the reporter's chance to catch PII. Customize the copy to match your tone or compliance wording. Turn off only when screenshots are disabled or never contain user data.

**Learn more** — [Screenshot preview docs](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_SCREENSHOT_PREVIEW.md)

### Use this key for

<a id="byok-key-scope"></a>

`byok.key_scope`

**Summary** — Where a key is used: all your apps (universal), every app in this organization, or this app only. New keys default to all your apps.

**How it works** — All my apps: one key for every app in every organization you own, so you add it once even when your apps live in several organizations. It reaches only organizations where you are an owner, never one you only administer or belong to, and only you can change or remove it. This organization: every app in it; owners and admins manage it. This app only: nothing else uses it. Each app tries its keys in this order: its own key, its old single key from before key pools, its organization's key, its owners' all-apps keys (by priority when an organization has several owners), then Mushi Mushi's own key. Change a key's scope from its row; each change is recorded in the key audit log. Supabase access tokens always stay with one app.

**Default** — `All my apps (when you own this app’s organization); otherwise this organization for owners and admins, else this app`

**Where it lives** — table `byok_keys.project_id | organization_id | owner_user_id (exactly one)` · endpoint `POST /v1/admin/byok/keys (scope), PATCH /v1/admin/byok/keys/:keyId/scope` · read by `every AI and web call through _shared/byok.ts resolveLlmKeys`, `resolveCursorApiKey`, `spend-down-worker`, `agent-pr-review`

**When to change** — Keep "All my apps" when one account pays for every app you own. Pick "This organization" when a team shares the bill, and "This app only" when one app must bill to its own account.

**Learn more** — [ADR 0031](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0031-universal-ai-keys-serve-every-app-their-owner-owns.md)

### Spend down expiring credits

<a id="byok-spend-down"></a>

`byok.spend_down`

**Summary** — Before a Cursor key's credits expire, Mushi Mushi sends open bugs to Cursor on its own so the credits fix something instead of lapsing.

**How it works** — From the start date (the expiry minus the days you pick) until the expiry, the spend-down worker runs every 10 minutes. It picks the apps this key already pays for (its own app, or for a shared key every app without a Cursor key of its own), takes the open reports not tried in the last week, best first by severity, judge score and a named component, and starts them as automatic Cursor fixes. It stops at your fixes-per-day number, at three fixes running per app, and at each app's auto-fix limits. It also pauses an app whose spend reliably is not producing mergeable work: looking at its spend-down runs of the last 14 days, with at least 20 to go on, its Opus "merge" rate is clearly under 20%, its "hold" rate clearly over 35%, or clearly over half its runs end without a pull request. A paused app still gets one fix a day as a probe. It resumes when newer runs bring it back above 25% merge, under 30% hold and under 45% without a pull request, when two probes in a row get "merge", when the old runs pass 14 days, or when an owner or admin presses Resume. Every fix opens a draft pull request; nothing merges. The section shows what the last 7 days bought: runs, pull requests, mergeable, merged, and the Opus review cost (the latest review of each pull request). When every app has nothing left to send (each open report was tried in the last week or the agent said it needs a person), the section says so and links to the reports, the live-site watch and QA stories, where new work comes from.

**Default** — `off; 10 fixes a day; starts 14 days before expiry`

**Where it lives** — table `byok_keys.spend_down_enabled, credits_expire_at, spend_down_model, spend_down_daily_limit, spend_down_window_days` · endpoint `PATCH /v1/admin/byok/keys/:keyId/spend-down` · read by `spend-down-worker edge function (cron every 10 minutes, :08 to :58)`, `GET /v1/admin/byok/spend-down`, `MCP get_spend_down_status`, `mushi keys spend-down`, `radar rule spend_down_idle`

**When to change** — Turn it on when a Cursor plan's included usage or a credit grant is about to expire unused. Raise the app's auto-fix daily limit under Settings, Spend limits, if you want more than three fixes a day on one app. Leave it off on a key you pay for per use.

**Learn more** — [ADR 0028](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0028-spend-down-expiring-agent-credits.md)

### Review changes

<a id="byok-review-followups"></a>

`byok.review_followups`

**Summary** — When the AI review of an agent's pull request says "fix first", Mushi Mushi sends it back to a new Cursor agent once with the review's findings, and the AI review checks the push.

**How it works** — Off until an organization owner or admin turns it on; turning it on also picks up the last 3 days of "fix first" reviews. Every 10 minutes the review worker looks for "fix first" reviews of the latest commit of pull requests a Mushi Mushi cloud agent opened (never a person's pull request, a fork, or a branch the agent did not create). For each, it starts a new Cursor agent on that pull request's branch with the report's summary and diagnosis and every finding about a file the pull request changed (findings that read as instructions to the agent, or whose fix carries a foreign URL or a shell command, are never sent), asking it to fix exactly those, add or adjust tests, run them and push to the same branch, or to explain why a finding is wrong. One round of review changes per reviewed commit and two per pull request; never on a "hold" (that needs a person) or a "merge"; never on a closed or merged pull request; never when the app's auto-fix is off. Each round of review changes counts against the app's auto-fix daily limit and the organization's review changes per day. Before each one, the model is checked against the Cursor key's model list (read at most once an hour); a model the key cannot run waits instead of starting. "Last round model" (optional) runs a pull request's second round of review changes, the one that happens only after the first did not satisfy the reviewer, on a stronger model such as Opus while the first stays on the cheaper one. When the agent pushes, Opus reviews the new commit, and the scoreboard shows the verdict after.

**Default** — `off; the key and model each app's fixes use; 30 a day` · range `1-200 a day`

**Where it lives** — table `organizations.review_followup_enabled, review_followup_key_id, review_followup_model, review_followup_escalation_model, review_followup_daily_limit` · endpoint `PATCH /v1/admin/byok/review-followups` · read by `review-followup edge function (cron every 10 minutes, :06 to :56)`, `GET /v1/admin/byok/review-followups`, `GET /v1/admin/byok/spend-down (reviewFollowups)`, `MCP get_spend_down_status`

**When to change** — Pick a key when one Cursor account's credits should pay for every app's review changes (for example credits about to expire). Pick a model the reviews say writes mergeable fixes. Turn it off if review changes keep ending with no change pushed.

**Learn more** — [ADR 0032](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0032-review-follow-ups-send-fix-first-prs-back-once.md)

### Framework tab

<a id="sdk-install-framework"></a>

`sdk-install.framework`

**Summary** — Picks which framework's install snippet you copy — React, Vue, Svelte, React Native, Expo, Capacitor, or Vanilla.

**How it works** — Pure UI toggle. Web frameworks (React/Vue/Svelte/Vanilla) wire up `Mushi.init()` from the one `mushi-mushi` package (framework adapters at `mushi-mushi/react`, `/vue`, `/svelte`) via the right adapter so framework error boundaries get hooked. Mobile frameworks (React Native / Expo) ship their own `<MushiProvider>` from `@mushi-mushi/react-native`. Capacitor uses the dedicated `@mushi-mushi/capacitor` plugin with `Mushi.configure(...)` and then `npx cap sync`.

**Default** — `react`

**When to change** — Pick whatever your app uses. Vanilla is the right answer for non-framework apps. For Capacitor → React Native migrations, see https://kensaur.us/mushi-mushi/docs/migrations/capacitor-to-react-native.

## Settings → Page-aware assistant

<a id="settings-page-aware-assistant"></a>

### Page-aware assistant

<a id="assistant-config-enabled"></a>

`assistant.config.enabled`

**Summary** — Adds an "Ask" tab to the SDK widget so users get answers about your app, grounded only in the page they're on and the knowledge you author.

**How it works** — Turns on an Ask tab in the widget when enabled. Each question hits POST /v1/sdk/assistant, which grounds answers in the published page context plus your knowledge corpus — it never reads user rows, source, or env. Uses your project LLM key (Anthropic primary, OpenAI fallback) and logs every turn.

**Default** — `false (off)`

**Where it lives** — table `project_settings.assistant_enabled` · endpoint `PUT /v1/admin/projects/:id/assistant` · read by `api edge function (POST /v1/sdk/assistant)`, `api edge function (GET /v1/sdk/config)`

**When to change** — Turn on once you have written a knowledge corpus (Advanced). Leave off if you only want bug reporting — the widget works fully without it.

**Learn more** — [Assistant docs](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_ASSISTANT.md)

### Tab label

<a id="assistant-config-label"></a>

`assistant.config.label`

**Summary** — The label shown on the assistant tab in the widget (e.g. "Ask").

**How it works** — Pure display string, capped at 24 chars. Returned in the SDK config so the widget can localise the tab without a rebuild.

**Default** — `Ask`

**Where it lives** — table `project_settings.assistant_label` · endpoint `PUT /v1/admin/projects/:id/assistant` · read by `api edge function (GET /v1/sdk/config)`

**When to change** — Rename to match your product voice ("Help", "Guide", "Concierge").

### Greeting

<a id="assistant-config-greeting"></a>

`assistant.config.greeting`

**Summary** — First message shown on an empty assistant thread.

**How it works** — Display-only, capped at 400 chars. Shown before the user types anything; it does not prime the LLM.

**Default** — `Hi! Ask me anything about this page.`

**Where it lives** — table `project_settings.assistant_greeting` · endpoint `PUT /v1/admin/projects/:id/assistant` · read by `api edge function (GET /v1/sdk/config)`

**When to change** — Set expectations — tell users what the assistant can and cannot help with.

### Starter questions

<a id="assistant-config-suggestions"></a>

`assistant.config.suggestions`

**Summary** — Up to 6 tappable starter-question chips shown on an empty thread.

**How it works** — Stored as a JSON array of strings (each ≤ 120 chars, max 6). The widget renders them as one-tap prompts to lower the cold-start barrier.

**Default** — `unset (no chips)`

**Where it lives** — table `project_settings.assistant_suggestions` · endpoint `PUT /v1/admin/projects/:id/assistant` · read by `api edge function (GET /v1/sdk/config)`

**When to change** — Seed with your top 3-6 FAQs so first-time users see what to ask.

### App knowledge corpus

<a id="assistant-config-knowledge"></a>

`assistant.config.knowledge`

**Summary** — Operator-authored text the assistant may cite — features, pricing, how-tos, FAQs. Capped at 40k chars and secret-scanned on save.

**How it works** — This is the only grounding source besides the live page context. It is sent to the LLM on every turn, so it must never contain secrets — the save endpoint rejects text matching key/token/connection-string patterns (SECRET_DETECTED). Never returned in the public SDK config.

**Default** — `unset` · range `max 40,000 chars`

**Where it lives** — table `project_settings.assistant_knowledge` · endpoint `PUT /v1/admin/projects/:id/assistant` · read by `api edge function (POST /v1/sdk/assistant)`

**When to change** — Expand it whenever users ask something the assistant could not answer. Review recent turns in Advanced → logs to find gaps. Never paste keys, tokens, or source.

