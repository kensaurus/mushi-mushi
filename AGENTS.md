# AGENTS.md — Mushi Mushi Agent Conventions

This file describes the autonomous agents, edge functions, and orchestration
patterns used across the Mushi Mushi monorepo. It follows the OpenAI
[ExecPlans](https://developers.openai.com/cookbook/articles/codex_exec_plans)
philosophy: self-contained, machine-readable plans that any AI coding agent
can execute without additional context.

---

## Positioning — read this before you touch any user-facing surface

> The canonical constitution is [`docs/VISION.md`](./docs/VISION.md). This block is the
> compressed copy so on-message behavior survives even when an agent only loads
> `AGENTS.md`. If this and `docs/VISION.md` ever disagree, `docs/VISION.md` wins — fix it
> here, don't fork it. Drift is enforced against by
> [`scripts/check-positioning-consistency.mjs`](./scripts/check-positioning-consistency.mjs).

**Product sentence (the one sentence).** The bug button for apps built with AI. A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.

The product sentence says what we build; the north star (the experience promise) is the test for how we build it. "North star" names only the experience promise ([ADR 0131](./docs/adr/0131-the-experience-promise-and-seven-promises.md)), never the product sentence.

**Category we own.** The bug button for apps built with AI ([ADR 0075](./docs/adr/0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md), the owner, 2026-11-30; it superseded "One place to improve AI-built apps", ADR 0058). The product is the diagnosis, delivered inside the editor or agent the user already has (MCP, CLI, skills). The free site check is a way in, labelled as one. Code map, checks and audits, journeys, tester rewards and voice are Labs, off by default per project; they never lead a public surface.

**Buyer.** The solo builder with an AI editor first (often called a vibe coder), the no-code builder on Lovable or Bolt second. Teams come later.

"Bug mediator" is the inside view (one queue between your users, your monitoring, your tracker, your chat and your coding agents), never a hero word. (Not "error monitoring", not "observability", not "QA platform" — those are someone else's words.)

**The app recipe** (ADR 0016) is diagnosis context, not a new category: every
recipe element is optional, renders "not connected" when empty, and changes
ship only as reviewed draft PRs. It never leads a public surface.

**Primary buyer.** The solo / indie **vibe coder** who builds fast with AI (Cursor, Claude Code, Lovable, Bolt), ships to real users, then loses afternoons when something breaks because they don't fully grasp the generated code. Small teams and agencies are secondary; the enterprise SRE running Sentry + Datadog + Firebase is explicitly *not* who we lead with.

**The public surface leads with the category and its three pillars** ([ADR 0058](./docs/adr/0058-one-stop-platform-to-enhance-vibe-coded-apps.md), replacing the one job of ADR 0056 and ADR 0052):
the free Production Check stays the first action (ADR 0056), and each pillar
is named with what it needs. Only what works free with no key of the user's
own is promised as free (for example: the journey map from real visits is
keyless, the site scan needs a Firecrawl key, code audits need the user's own
agent). Integrations, voice, rewards and self-host live on docs pages one
click away; the operator cockpit never appears on the public path.

**Portfolio operator** (ADR 0017) is the same vibe coder with several apps.
Portfolio and radar features never lead a public surface; the claim is
"nobody bundles this for a solo operator", never "nobody does this".

**The three things we will not do** (drift tripwires):

1. **We will not require a monitoring stack to get value.** Standalone-first, always — every inbound integration is an optional on-ramp, never a prerequisite.
2. **We will not make you rip anything out.** Sentry, Linear, Slack, your agents all stay — Mushi mediates between them. Enterprise plumbing (SSO, region routing, Helm) still lives in `docs/operators/` and never leads.
3. **We will not let the surfaces diverge.** The tagline, the product sentence, and the buyer stay identical across npm, repo, landing, and this file.

The "is this drift?" test for any feature you build or surface you write: *"Does this help a solo vibe-coder find and fix what is wrong with their app — a bug, a journey where people get stuck, or a code problem — faster, without leaving their editor?"* Yes → it can lead. No, but operators need it → `docs/operators/`, never the hero.

**Engineering yardstick** ([ADR 0039](./docs/adr/0039-better-models-make-mushi-better.md)). Before you build or change a feature, ask: *"When the models get better, does this get better on its own?"* The model is a setting, never a constant (project or organization column → edge secret → code default). Facts and safety (advisory matching, merge gates, test proof, budgets, permissions) are deterministic code; judgement (diagnosis, fix plans, review) goes to the model. Feed the model evidence, not prompt workarounds, and store outcomes per model so "better" shows.

**How we build: the north star.** Every page, check, worker and message serves the experience promise: *never take the user's flow away from their intent; when it happens, make it visible and recoverable* ([ADR 0131](./docs/adr/0131-the-experience-promise-and-seven-promises.md), [`docs/experience/`](./docs/experience/README.md)). Name the promise (N1–N7) a change serves; classify how an experience broke with the codes in [`docs/experience/breakdowns.md`](./docs/experience/breakdowns.md); never show those codes to people. Keep how likely, how much evidence and what to do apart, and never show a model's own confidence as a number ([ADR 0133](./docs/adr/0133-every-judgement-shows-likelihood-evidence-and-action-apart.md), [`docs/experience/confidence.md`](./docs/experience/confidence.md)). Public versions: [the experience promise](https://kensaur.us/mushi-mushi/docs/concepts/experience-promise), [how an experience broke](https://kensaur.us/mushi-mushi/docs/concepts/how-it-broke) and [evidence, not confidence](https://kensaur.us/mushi-mushi/docs/concepts/evidence-not-confidence); the landing's "Built on one promise" section links them.

**Decision memory.** Before proposing a change to architecture, dependencies, conventions, positioning, or testing posture, read [`docs/adr/INDEX.md`](./docs/adr/INDEX.md). Do not contradict an Accepted ADR silently — surface it, cite the ADR, and ask. A reversal produces a superseding ADR, by the human, on purpose. New decisions that meet the bar in the index land as an ADR in the same PR.

**Parked work.** Read [`docs/BACKLOG.md`](./docs/BACKLOG.md) before planning. New parked work adds a `BL-` row in the same PR.

---

## Agent Inventory

<sub>19 pipeline agents — run <code>pnpm docs-stats</code> for live edge-function, migration, and package counts. Checked Oct 16 2026: every function under <code>packages/server/supabase/functions/</code> is named on this page, and the CLI table matches the command groups registered in <code>packages/cli/src/index.ts</code>.</sub>

| Agent | Location | Trigger | Description |
|-------|----------|---------|-------------|
| `classify-report` | `supabase/functions/classify-report/` | `reports` INSERT | LLM triage: severity, category, blast-radius. A Sentry error's stack reaches triage: Stage 1 shows up to two stacks (repo files first), Stage 2's fenced Sentry context and the judge list the files (identifier-shaped only, D23); an issue-alert report is filled from the issue's latest event first (`_shared/sentry-event-enrich.ts`) |
| `fix-worker` | `supabase/functions/fix-worker/` | manual / classify result | Opens a draft GitHub PR for a fix and queues its Opus review. The PR stays a draft until `agent-pr-review` says merge on its head (ADR 0047). Repos that skip CI on drafts then run their checks. Refactored to import branch/commit/PR helpers from `_shared/github-pr.ts`. A cloud dispatch on a report that had earlier attempts adds what they did (each PR's latest Opus review and serious findings, or the agent's no-PR note), screened and fenced (`_shared/prior-attempts.ts`), so a re-dispatch does not repeat a rejected theory. |
| `sdk-upgrade-worker` | `supabase/functions/sdk-upgrade-worker/` | POST from `sdk-upgrade` route | **NEW** Reads the connected repo's `package.json`(s), bumps `mushi-mushi` and `@mushi-mushi/*` to latest npm versions, opens a draft PR + marks ready. Writes result to `sdk_upgrade_jobs`. When the host has `.github/workflows/mushi-sdk-lockfile.yml` (ADR 0019) it pushes the bump as one commit and parks the job in `awaiting_lockfile` instead of opening the PR. Guards: allow-listed paths, semver-only bumps, vault token resolution, `requireServiceRoleAuth`. |
| `sdk-versions-cron` | `supabase/functions/sdk-versions-cron/` | pg_cron daily 02:30 UTC + release.yml | **NEW** Fetches latest stable version for `mushi-mushi` and every `@mushi-mushi/*` package from the npm registry and upserts into `sdk_versions` so freshness chips are accurate between hand-authored migrations. Service-role bearer (pg_cron) or a GitHub OIDC token from `release.yml` (`_shared/github-oidc.ts`). |
| `sdk-release-sync` | `supabase/functions/sdk-release-sync/` | pg_cron every 5 min | **NEW** Polls GitHub for active SDK upgrade jobs (`pr_opened \| ready_to_merge \| blocked \| merged \| deploying`): fetches PR detail, latest check-run, and deployment status (normalized via `normalizeDeployStatus`), then upserts CI/deploy/release status into `sdk_upgrade_jobs` to drive the release-cockpit chips. First opens the PR for `awaiting_lockfile` jobs once the host lockfile workflow pushed (or after 30 min, with a note). `requireServiceRoleAuth`. |
| `inventory-propose` | `supabase/functions/inventory-propose/` | manual / cron | Proposes user-story inventory from SDK observation data |
| `story-mapper` | `supabase/functions/story-mapper/` | POST /map-from-live | Crawls live app URL (Firecrawl/Browserbase) → Claude drafts `inventory.yaml` → `inventory_proposals` (source=live_crawl); opt-in Cursor Cloud PR |
| `test-gen-from-story` | `supabase/functions/test-gen-from-story/` | POST /stories/:id/generate-test | User story → Playwright TypeScript test + Firecrawl YAML + draft GitHub PR + `qa_stories` row; gated by `automation_mode` |
| `test-gen-from-report` | `supabase/functions/test-gen-from-report/` | manual | LLM generates a Playwright test from a bug report + opens a PR |
| `pdca-runner` | `supabase/functions/pdca-runner/` | queued runs / cron | Producer/Critic PDCA loop; **mode=qa_story_improve** analyzes failed qa_story_runs and proposes improved tests (source=pdca) |
| `inventory-crawler` | `supabase/functions/inventory-crawler/` | cron / manual | Crawls app routes to populate `inventory_nodes` |
| `inventory-gates` | `supabase/functions/inventory-gates/` | manual | Runs gate checks (dead handlers, mock leaks, …) |
| `judge-batch` | `supabase/functions/judge-batch/` | cron | Grades LLM fix quality; feeds `judge_results` |
| `generate-synthetic` | `supabase/functions/generate-synthetic/` | cron | Synthetic-monitor smoke tests via Playwright |
| `qa-story-runner` | `supabase/functions/qa-story-runner/` | cron (every minute) | Executes QA Coverage stories via Firecrawl / Browserbase / local; gates on `approval_status = 'approved'` |
| `intelligence-report` | `supabase/functions/intelligence-report/` | cron | Weekly LLM narrative from KPI trends |
| `a2a-push-notify` | `supabase/functions/a2a-push-notify/` | manual / other agents | Sends A2A protocol notifications to connected agents |
| `backend-drift-scanner` | `supabase/functions/backend-drift-scanner/` | cron daily 03:05 UTC | Snapshots each linked project's Supabase schema via read-only MCP, diffs vs previous snapshot, writes `gate_findings` of type `schema_drift` for dropped columns / missing RLS / unexpected table changes |
| `skill-sync` | `supabase/functions/skill-sync/` | pg_cron `mushi-skill-sync-daily` 02:50 UTC (every enabled source) + POST /v1/admin/skills/sources/:id/sync | Fetches SKILL.md files from allowlisted GitHub repos (any skills.sh-compatible repo, default: kensaurus/skills) at the commit the ref resolves to, parses frontmatter + chain_slugs, embeds descriptions (pgvector), upserts `agent_skills` catalog; category = the family in the pack's own index (`docs/SKILLS.md`, else `skills/<x>/references/index.md`), else the slug prefix (`_shared/skill-pack-meta.ts`); records `skill_sources.last_synced_sha`, `last_synced_version` (root package.json), `last_sync_stats` and a readable `last_sync_error` when GitHub refuses files (migration `20261207155000`); an unchanged commit after a clean sync costs one GitHub call; secret-pattern scan guard; drives `classify-report` Stage 2 skill recommendation. `GET /v1/admin/skills/sources?include=shared` adds the sources other apps own (`_shared/skill-source-view.ts`: repo, commit and owner app for the same team, counts and version only for anyone else) |

### Infrastructure worker edge functions (not pipeline agents)

Cron, billing, retention, and platform hygiene workers live alongside the 19 pipeline agents above. They are **not** user-facing agents but must be deployed for a **complete self-host**. Full list: run `pnpm docs-stats` and inspect `packages/server/supabase/functions/`.

| Function | Role |
| --- | --- |
| `fast-filter` | Stage-1 cheap triage before `classify-report` (invoked by `api`) |
| `ci-sync` | Every 10 minutes: hands out the steps of one pass to `ci-step`, one after the other (ADR 0157, `_shared/ci-pass.ts`). With a fix id it refreshes that one fix |
| `ci-step` | One step of that pass in a worker of its own (`_shared/ci-steps.ts`): open fix PRs, reports stuck in Fixing, fixes shipped in a release, revert PRs, "Mushi check" runs (ADR 0116, `_shared/pr-check-db.ts` `sweepPrChecks`), side-by-side looks, missing review contracts. Marks in `ci_step_marks` keep two workers off one step and count cuts |
| `ci-jobs-collector` | Every 10 minutes (:02 to :52; Plan 022, ADR 0033): reads GitHub Actions runs updated in the last 2 h on every branch of each project's repos (≤40 calls a tick, fair across projects), classifies each job (`_shared/ci-infra.ts`: runner lost, waiting for a runner and queue expired are infra, never code failures) into `ci_jobs`, derives `ci_runners` (one-job `<label>-<seconds>` runners fold into their label), reads the repo runner list when the token has Administration: read, records each repo's visibility and owner once a day (Metadata: read; ADR 0037: public repos run GitHub minutes free), and deletes job rows and samples older than 30 days. Hosted vs self-hosted comes from the job's `runner_group_name` ("GitHub Actions" = hosted). `GET /v1/admin/ci/overview?refresh=1` live-syncs queued and running jobs at most once a minute per project. Host health arrives through `POST /v1/ingest/runner` with a `runner:write` key only (`mushi runner heartbeat` / job hooks). Cost and speed (ADR 0037): `GET /v1/admin/ci/compare` (SQL aggregate `ci_runner_comparison`, cost figures per organization in `ci_cost_settings`; MCP `get_ci_costs`, `mushi runner compare`), read-only; money is always estimated. Where CI runs (ADR 0037): `api/routes/ci-placement.ts` previews and requests a change to one allowlisted repo variable (`LINUX_RUNNER`, `RUNNER_<WORKFLOW>`, and `CI_PROFILE` economy/thorough where a workflow reads it) as a legacy-backed GitHub `connector_actions` row; an owner/admin console session approves (1 h) and executes it; the GitHub connector's act() checks the allowlist, `ci_runner_policies` and a compare-and-set (409 `VARIABLE_MOVED`) with the project's stored PAT, else the repo's GitHub App installation (ADR 0037 amendment 2026-10-30); each tick also evaluates `ci_placement_watches` from `ci_jobs` (the next 10 moved jobs) and switches back a time-boxed move to GitHub-hosted (`revertAfterHours` in the approved payload) when due (`_shared/ci-placement-timebox.ts`). Never runner labels, registrations or a dispatcher. The real bill (2026-10-27, migration `20261027091500_ci_billing_real_bill`): with the calls a tick leaves over, once a day per (organization, GitHub owner) it reads this month and last month of GitHub's billing usage API (`/users|organizations/{owner}/settings/billing/usage`, Actions only, `_shared/ci-billing.ts`) with the project's own stored token only (never the App installation or the platform `GITHUB_TOKEN`) into `ci_billing_daily`, recording refusals in plain words in `ci_billing_sync` (retried a day later); `mushi runner bill --push` uploads the same rows from the user's own `gh` login (`POST /v1/admin/ci/bill`, mcp:write). `GET /v1/admin/ci/bill` (MCP `get_ci_bill`, console `CiBillCard`) serves net/gross/discount per repo, SKU and day as measured, plus the agent PR share estimated from `ci_jobs`. Each tick also lists closed pull requests once a day per repo and reads up to two PR file lists (`ci_pull_requests`: merged, docs-only) for the cost rules in `_shared/ci-cost-rules.ts` (cron_too_frequent, missing_path_filter, push_reruns_pr_checks, duplicate_gate, no_affected_only, abandoned_pr_minutes, macos_on_pr), which price their saving from billed minutes (`ci_cost_facts`) |
| `ci-cost-fix-worker` | Fired by `POST /v1/admin/ci/cost-fixes` (console "Open fix PR" on CI advice, `mushi runner fix`, MCP `open_ci_cost_fix`), ADR 0047: reads one workflow file through the Contents API, applies one edit (`_shared/ci-cost-fix.ts`: `add_concurrency`, `skip_drafts`, `weekly_cron`, `ignore_docs_paths`; idempotent, comments kept; reads the default branch's required checks and refuses without them; a required job is never skipped on drafts but fails at a first step "Draft PRs run no CI"; the docs filter is refused on a workflow with a required or required-looking check or an existing `paths`; concurrency and weekly cron are refused on deploy/release workflows), stores the workflow's billed minutes per day for the 14 days before from `ci_jobs`, and opens a **draft** PR with a `ci:` title (`ci_cost_fix_jobs`, service role only). `GET /v1/admin/ci/cost-fixes/:id` notices the merge and stores the minutes per day after it (up to 14 days), so the saving shown is measured. With `{ bundleId }` (POST `/v1/admin/ci/cost-fix-rollout`, the console's "Apply to every app", `mushi runner fix --all --apply`, MCP `apply_ci_cost_fix_rollout`) it opens ONE draft PR for several fixes in one repo (`_shared/ci-cost-fix-bundle.ts`: rows sharing `ci_cost_fix_jobs.bundle_id`; each workflow read once and its kinds applied in turn; refused items listed in the body, no PR when all are refused; each workflow measured once). `requireServiceRoleAuth` |
| `retention-sweep` | Applies data-retention policies |
| `stripe-webhooks` | Stripe subscription + invoice events |
| `slack-interactions` | Slack interactive payloads + threaded replies |
| `webhooks-github-indexer` | GitHub App push → codebase RAG indexer; every non-draft pull request (opened, new commits, reopened, ready) and GitHub's Re-run start "Mushi check" (ADR 0116: screens base vs head, design rules, comprehension and destructive-action rules; check run via the App, `pr_check` job scope) |
| `usage-aggregator` / `usage-alerts` | Stripe meter events + quota alerts |
| `anomaly-detector` | Hourly anomaly scoring |
| `codebase-analyze-worker` | Builds symbol graph on push / manual re-analyze |
| `console-knowledge-build` | Rebuilds console knowledge corpus |
| `integration-health-probe` | BYOK + integration probe cron |
| `plugin-dispatch-retry` | Retries failed outbound plugin deliveries |
| `qa-story-runner` | Scheduled QA story execution (also listed above) |
| `sdk-versions-cron` / `sdk-release-sync` | SDK freshness catalog + upgrade PR CI sync |
| `sentinel-audit` | Inventory drift vs SDK observations |
| `sentry-seer-poll` | Proactive Sentry Seer intake |
| `soc2-evidence` | Compliance evidence snapshots |
| `status-reconciler` | Inventory action status derivation |
| `synthetic-monitor` | Periodic health-check + post-PR probes |
| `tremendous-redemption-worker` | Reward payout fulfillment |
| `mistake-clusterer` / `mistake-summarizer` | Closed-loop mistake clustering + lesson summarization |
| `release-builder` | Auto-drafts release notes / changelog credit |
| `promise-snapshot` | Daily (23:40 UTC) keeps each app's N1–N7 numbers in `metric_series` (`promise.*`) for the Experience goals trend; 400-day retention |
| `contract-graph-builder` / `drift-walker` | API contract graph + live-route drift crawl |
| `prompt-auto-tune` | Classifier / prompt A-B tuning from judge feedback |
| `library-modernizer` | Library modernization proposals |
| `invitation-reminders` | Pending invite reminder cron |
| `lifecycle-emails` | Hourly at :37; four activation emails for new accounts (day-0 welcome, day-2 nudge, day-7 stalled, day-7 activated). Off until `mushi_runtime_config.lifecycle_emails_enabled = 'true'`; idempotent through `lifecycle_email_sends` |
| `recompute-tester-reputation` | Tester marketplace reputation recompute |
| `reward-payout-aggregator` | Aggregates reward payout batches |
| `recipe-collector` | Daily (03:35 UTC) refresh of each project's `mushi.recipe.json` + DTCG tokens into `app_recipe_snapshots`, then the `design_drift` deviance scan (Plan 019 Phase 1b) |
| `radar-scan` | Daily (04:05 UTC) hole checks per project (Plan 020): public probes (store names, listing locales, domain and certificate expiry, security headers, privacy link) and store-policy rules read from the repo → `gate_runs` gate `portfolio_radar`. Host CI pushes `portfolio_radar_ci` via `POST /v1/ingest/radar` (`mushi radar scan --push`) |
| `operator-digest` | Hourly at :20; sends each organization's opt-in daily digest (new reports, holes, releases, AI spend jump; weekly signups/activations per app on `gtm_weekday`) once a day at its `send_hour_utc` to Slack, Discord, Teams, Telegram (each through one project's existing connection), email or push (Plan 020 §9; `operator_digest_settings`, off by default) |
| `store-review-intake` | Every 6 hours at :45; per-project opt-in (`project_settings.store_review_intake_enabled`): reads App Store / Google Play reviews through the project's bound store connectors, dedupes in `store_review_items`, files reviews at or under `store_review_max_rating` (default 2) as reports with `source = 'store_review'` |
| `site-watch-poll` | Hourly at :14, and about 1 and 2.5 min after "Check now"; reads the finished checks of each project's Firecrawl monitor (live-site watch, ADR 0024; `site_watches`, billed to the project's Firecrawl key). The monitor is scrape targets over a page list, every URL marked `mushi_monitor=watch` (ADR 0059, no crawl), refreshed once a day after the check from `/v2/map` and the check's pages, PATCHed only when the page set changes; and records each broken page (5xx, linked 4xx, load error, judged breakage) as a suspect in `site_watch_pages`. A suspect files as a report with `source = 'site_watch'` only after a second failure (ADR 0029): a confirm scrape on the project's own key (`/v2/scrape`, `waitFor` 10 s, fresh; ≤6 per run shared fairly across watches, never on the platform env key) still sees it broken, or, for 5xx/4xx/load errors only, two checks in a row. Low-severity fallbacks: a confident judged break left inconclusive for 2 checks ("unconfirmed"), a 5xx found healthy 3 times in 7 days ("intermittent"). Judge fail-open is never evidence; a healthy confirm drops the suspect; one open finding per page |
| `site-audit` | Hourly at :29, and right after "Run now" (`POST /v1/admin/projects/:id/site-audit/run`, 3 an hour per app); the site audit (ADR 0040, `site_audits`, off by default, billed to the project's Firecrawl key): every `cadence_days` (default 7) maps the live site and starts a fresh Firecrawl batch scrape (html + links + markdown, ≤`page_limit` pages under `base_url`, the site watch's user agent), then on a later tick runs deterministic rules (`_shared/site-audit.ts`: dead internal/external links and images by 404/410/5xx/unreachable only, missing title/description/lang, localized metadata in another script, another locale's text in the body, links that drop the locale, images without alt) and files one report per failing rule (`source = 'site_audit'`, `site_audit_findings`); an open report is refreshed, a dismissed one never refiled, a fixed one refiled when the rule fails again. Settings and Run now on /credits |
| `search-rank` | Daily at 04:47, and right after "Check now" (`POST /v1/admin/projects/:id/search-ranks/run`, 3 an hour per app); search rank check: for each keyword in `search_rank_keywords` not checked in 7 days (≤40 a run), Firecrawl `/v2/search` top 20 in its country on the app's own Firecrawl key, stores the app's position (`_shared/search-rank.ts`, its watched/audited address as target), the leading hosts and a `search_rank_history` row. Keywords edited on /credits; files no reports |
| `spend-down-worker` | Every 10 minutes (:08 to :58); spend-down mode (ADR 0028): for each Cursor key with spend-down on and inside its window (`byok_keys.credits_expire_at` minus `spend_down_window_days`), dispatches the best open reports of the apps the key already serves (ADR 0023 order) as automatic `cursor_cloud` fixes, up to `spend_down_daily_limit` a day, inside each app's auto-fix caps, ≤3 running per app (`project_settings.autofix_max_concurrent` lowers it where every agent push runs slow or shared CI); the stop-loss (ADR 0028 amendment) pauses an app when, over its spend-down runs of the last 14 days (newest 40, 20+ samples, after its last Resume), the one-sided 95% Wilson bound puts its Opus merge rate under 20%, hold rate over 35% or no-PR share over 50%; a paused app gets 1 probe dispatch a day and resumes on 25% / 30% / 45% point estimates, 2 merged probes (which also reset its window), aging out, or Resume (`POST /v1/admin/byok/spend-down/projects/:projectId/resume`, console); logs `spend-down.paused` / `spend-down.resumed` once per change; a report whose newest PR Opus held is retried after 12 h, under 3 attempts, with the earlier attempts' findings in the prompt (ADR 0028 amendment 2026-10-24, `reportsToRetryAfterHold`); a key Cursor refuses for its usage limit is marked `byok_keys.exhausted_until` (6 h): new agents and spend-down's app assignment go to the next key in the pool while its running agents keep polling with the key recorded on the attempt (`external_agent_ref.key_id`); one tick per key via the `byok_keys.spend_down_claimed_until` lease; skips a report a local worker holds (ADR 0048) or that waits in a local lane's queue (ADR 0042 amendment); writes `spend_down_last_summary`. `GET /v1/admin/byok/spend-down` adds each key's 7-day scoreboard (runs → PRs → Opus verdicts → merged, latest review cost per PR) computed on read, per-app detail limited to the caller's apps |
| `agent-pr-review` | Every 10 minutes (:03 to :53), and on `POST /v1/admin/fixes/:id/review`; the agent PR review gate (ADR 0030): claims up to 8 due `fix_reviews`, one per project, re-reviews of a pushed PR before first reviews (queued when a cloud agent's PR is accepted as a fix, and 5 min after a push to a reviewed PR), each under a `run_id` claim token, sends the report, PR description, CI state and a budgeted diff to Claude Opus 5.5 on the project's own Anthropic key (skipped, with the reason stored, without one or when `project_settings.agent_pr_review_enabled` is off), stores the merge / fix_first / hold verdict with tokens and cost, adds a `reviewed` fix event and one PR comment, then readies the draft only on merge at the reviewed head (ADR 0047; fix_first and hold stay drafts; a fix-worker draft also needs its model's own check to have passed; with no review possible, a never-reviewed fix-worker draft falls back to that self-check). Repos that skip CI on drafts then run their checks. `{ backfill: true, limit }` queues open cloud-agent and fix-worker PRs that have none |
| `review-followup` | Every 10 minutes (:06 to :56); review follow-ups (ADR 0032): when an Opus review (ADR 0030) says `fix_first` on a PR's current head, starts one NEW Cursor agent on that PR (`repos[].prUrl`, `workOnCurrentBranch: true`, `autoCreatePR: false`, deterministic agent id) with the report's summary and diagnosis and every finding, to fix exactly those, add tests and push to the same branch. Only PRs a cloud agent opened (`cursor_cloud` / `github_cloud_agent`), whose live head is the agent's own branch in the base repo (no forks); once per (fix attempt, reviewed head), ≤2 per PR, never on hold / merge / a closed or merged PR / auto-fix off; findings screened (only files the PR changed; none reading as instructions to the agent or whose fix carries a foreign URL or a shell command). Key and model per organization (`organizations.review_followup_*`; `review_followup_escalation_model` runs a PR's last round on a stronger model, ADR 0032 amendment 2026-10-23; off by default, `review_followup_enabled_at` + 3 days of backlog, 30 a day; deleting the chosen key turns it off; never the platform env key; model checked against the key's `GET /v1/models`, cached 1 h, unlisted waits); inside the app's auto-fix caps (`checkAutofixBudget` counts follow-ups), not stopped by the spend-down stop-loss. `run_id` claims; Cursor 4xx skips (`cursor_rejected`), 5xx/429 back off on `cursor_failures`; a deleted key stops the run's watch (`key_removed`), never falls back; polls the agent, cancels it after 6 h, re-queues the review with force on a push, `followup` fix events, `verdict_after` once the new head is reviewed (`fix_review_followups`). CI repair (ADR 0032 amendment, 2026-10-22): a `merge` review whose head fails CI on the code (`ci_jobs`, latest attempt per job; never an infra stop, an approval or a workflow-file error) queues one `kind = 'ci_repair'` follow-up under the same caps and rules, with the failing check names and a screened, bounded log excerpt (`GET /actions/jobs/{id}/logs`), asking the agent to make CI green without weakening tests |
| `fix-verifier` | Every 10 minutes (:04 to :54), and on `POST /v1/admin/fixes/:id/verify`; verified fixes (ADR 0035, Plan 024): for each open cloud-agent PR whose Opus review is about its head (≤10 a tick, ≤3 per app), stores the merge gates for that head in `fix_merge_gates` under a `run_id` claim: Opus review merge, CI green (an infra stop is pending, ADR 0033), the host's **Mushi verify** check (`docs/templates/mushi-verify.yml`: a changed test fails without the fix and passes with it), no weakened tests (deleted test files, removed assertions, `.skip`/`.only`/`@ts-ignore`/`eslint-disable`…, CI config, lockfiles, snapshots over 50 lines, the app's protected globs), the diff budget (`verify_max_files` / `verify_max_lines`), then a second review by another model family on the app's own OpenAI or OpenRouter key (never the platform key; none = unavailable). When all pass and `project_settings.verified_auto_merge` is on (off by default), merges under the daily limit through `gatedMergePullRequest` as a service caller pinned to the head (it can never override a hold). Watches Mushi merges for 72 h (CI on the merge commit, a reopened report, a new report in a changed file) into `fix_regressions`, sets `fix_attempts.regressed_at` (counted as a hold by the spend-down stop-loss) and, with `auto_revert = 'pr'`, opens a `mushi/revert-<sha>` PR only when no later commit touched the fix's files; never merges a revert. Each tick also sweeps bugs whose fix went live in the last 30 days and writes `verified` (resolution kind `acceptance` or `signal`) when a production acceptance check or a quiet Sentry signal proves it (ADR 0139, `_shared/live-proof.ts`), as a system actor with no reporter notice and no points |
| `vuln-watch` | Daily at 05:25 UTC, and on "Check now" (`POST /v1/admin/projects/:id/vulnerabilities/scan`, also started by `POST /v1/admin/projects/:id/radar/run`); known holes (ADR 0038): reads the primary repo's lockfiles (npm, pnpm, yarn, composer, poetry, uv, pinned requirements, go.sum) and runtime pins (Dockerfile `FROM`, `.nvmrc`, `.tool-versions`, composer `config.platform.php`, go.mod `toolchain`) at the default-branch head, skipping fixtures and examples; matches exact versions on OSV.dev `querybatch` (runtimes through OSV's Bitnami and Go `stdlib` records, plus the hand-kept `runtime_advisories` table for the days before OSV has them, php2shell first), caches records in `vuln_advisories` (refetched when OSV's `modified` changes, ≤300 a run), enriches from CISA KEV (daily) and EPSS (`vuln_cve_signals`), stores `dependency_vulns` (coordinates only, never a lockfile), files one `security_advisory` report per (package, fixed version) per repo for production versions with a fix, status `classified` with a plain-English template and no model call (no diagnosis quota), up to `project_settings.vuln_reports_daily_limit` (default 10) a day, and records gate `portfolio_radar_vulns` (rules `known_vulnerable_dependency`, `runtime_end_of_life` from endoflife.date). Severity: KEV → critical; EPSS ≥ 0.1, CVSS ≥ 9 or a critical label → high; imported → +1; dev-only → info, never filed. Only package names and versions leave Mushi |
| `merge-queue` | Every 5 minutes (:01 to :56), and right after a person queues PRs on `/fixes` (`POST /v1/admin/merge-queue`, console only); "Merge when ready" (ADR 0041): one queued PR per repo at a time (`fix_merge_queue`): behind → GitHub update-branch, CI running → wait, CI failed / branch protection → blocked with the reason (re-checked only where nothing else in the repo moves), clean → merged as a service caller through `gatedMergePullRequest` pinned to the head (needs an Opus merge verdict on that exact head; a stale one is re-queued and waited for), then `finalizeFixMerge`; a conflict → a Cursor agent on the PR branch with the organization's review follow-up key and model, only while follow-ups are on, ≤2 per PR, given up after 90 min without a push; or a local worker lane in `conflicts` mode (ADR 0049) claims the row (`fix_merge_queue.local_claim_id`, counted in the same ≤2), the tick then leaves it alone until the lane's push moves it on (Opus re-reviews the new head) or its claim ends; `merge_queue` fix events. Release trains (ADR 0044, default `project_settings.release_mode = 'train'`): per repo, once per `train_interval_minutes` (360) or at `train_max_members` (15) ready, merges the Opus-approved PRs into one `mushi/train/<UTC>` branch (GitHub merges API) and one train PR (`release_trains`), CI once, then `gatedTrainMerge` re-checks each member and merges with a merge commit; red → bisect (first half again, a lone failure held); a member that leaves the queue or loses its approval rebuilds the train; `security_advisory` and critical reports take the single-PR express lane; mode and interval via `PUT /v1/admin/projects/:id/release-settings` (console). Amendment 2026-10-26 (Proposed): a PR rides only when not a draft and its own head CI is green (red on its own code → held for the CI-repair follow-up; red only where the base is red, or behind an aggregator skipped there → waits unblamed); approved drafts are marked ready one per repo per tick; a member that failed alone at a head, or rode 5 red trains there in 7 days, sits out until a new commit; a train app's conflict rows are worked every tick, at most 2 agents per repo |
| `skill-runs` | Every 10 minutes (:07 to :57), and right after a person starts one on /credits (`POST /v1/admin/projects/:id/skill-runs`, console only); skill runs (ADR 0042): one measurable skill from the synced catalog (`SKILL_RUN_SKILLS`) on one scope of one app, ≤5 rounds (`skill_runs`, ≤5 active per app). Files each round as a classified report (`source = 'skill_run'`, reporter `cron:skill-runs`) with the task, the before/after measurement and the skill's SKILL.md (≤12,000 characters); spend-down dispatches it on the app's pooled Cursor key, or, for a run started with **Run on** a local lane (`skill_runs.lane_id`, ADR 0042 amendment 2026-10-27), it goes into that lane's queue and never to the cloud. With `auto_merge` (default on) an Opus-approved round PR is put into `fix_merge_queue`. Next round after a merge (naming the merged rounds); done on `already_fixed`/`not_actionable` or the last round; stopped on `needs_human`, `wrong_repo`, a dismissed round or a closed PR |
| `healthz` | Unauthenticated liveness + cheap DB probe (`{status, db, version}`); `verify_jwt = false` |
| `linear-oauth-callback` | Completes Linear OAuth; vaults tokens; registers inbound webhook |
| `webhooks-linear` | Linear issue push webhooks (HMAC); completed marks the linked open report fixed, canceled or duplicate leaves a team note |
| `webhooks-linear-agent` | Linear agent sessions. Not offered to anyone yet: it needs a rebuild against Linear's published schema (BL-302) |
| `reporter-notify-fanout` | Email / push for a developer reply to a reporter; enqueued by the `report_comments` trigger, which stays the in-app writer (Plan 018) |

Also: **`api`** (Hono REST router), **`api-ext`** (the overflow half of the admin API: `api` forwards the CI runner, verified-fix, inventory, Ask Mushi, Codebase Atlas, modernization / super-admin, agent-skills, QA coverage, full-stack audit, pipeline, tester-marketplace, per-app Home, setup-gaps, Health check (`health-checks.ts`: `/v1/admin/health-checks`), release-batch, server doctor (`/v1/admin/doctor`), review follow-up settings (`/v1/admin/byok/review-followups`, `/v1/admin/byok/cursor/models`; moved 2026-10-29 to keep `api` under its upload budget), spend-down (`/v1/admin/byok/spend-down`, `…/projects/:projectId/resume`, `/v1/admin/byok/keys/:keyId/spend-down`; moved 2026-10-30, same reason) paths there with the caller's headers, because `api` hit Supabase's 5 MB deployment size limit on 2026-10-21 and again on 2026-10-22 (tester marketplace moved 2026-10-26); public URLs are unchanged, `_shared/edge-proxy.ts`; `scripts/deploy-edge-function.test.mjs` holds `api`, `api-ext`, `api-loop`, `api-more`, `api-repo` and `api-work` under the last upload size known to deploy), **`api-more`** (the third overflow half, since 2026-12-04 r2 when `api`, `api-ext` and `api-loop` were each within 60 KB of their budgets: the Security page's security check (ADR 0095), AI and agents scan (ADR 0101) and endpoint probes (ADR 0107), the quality gate and rollback (ADR 0102), and from `api` lessons and clusters (`lessons.ts`, incl. `/v1/sync/lessons`) and content quality; since 2026-12-05 the codebase diagram from `api-loop` (moved on to `api-repo` on 2026-12-09), and the design CI push and recipe drift (`recipe-ingest.ts`) from `api-ext`, and MCP usage and org keys (`mcp-admin.ts`) and the in-app assistant (`sdk-assistant.ts`) from `api`, each for its budget; since 2026-12-06 the radar, docs migration progress, Telegram binding (`telegram-admin.ts`), app groups (`project-groups.ts`), open pull requests (`pull-requests.ts`) an app's backend views (`backend.ts`) and the A2A Tasks surface (`a2a-tasks.ts`, SSE through the proxy) from `api`; the Signals tab's strip per screen (`signal-heat.ts`) moved on to `api-ext` on 2026-12-24 for `api-more`'s budget; deploys put `api` after the functions it forwards to, `scripts/edge-fns-affected.mjs` deployOrder), **`api-repo`** (the fourth overflow half, since 2026-12-09 when `api-ext` and `api-more` went over their upload budgets and `api-loop` had about 35 KB left: the groups that read or change an app's connected repo, the Codebase Atlas (`codebase-understand.ts`), the codebase diagram and its public page (`repo-diagram.ts`) and the codebase digest (`repo-digest.ts`) from `api-more`, and SDK upgrade PRs (`sdk-upgrade.ts`) from `api-ext`; since 2026-12-14 plugins and the plugin marketplace (`plugins-marketplace.ts`) from `api`, for its upload budget; for one release `api-ext` and `api-more` pass those paths on to it for callers still on the previous `api`, so deployOrder puts `api-repo` first), **`api-work`** (the fifth overflow half, since 2026-12-25 when `api-more` reached its upload budget: work on a person's own machine, local workers (`work.ts`, `work-status.ts`, `work-collapse.ts`: `/v1/worker/*`, `/v1/admin/work/*`; `api` answers the heartbeat itself) from `api-more`, which passes them on for one release, and upkeep (`upkeep.ts`, ADR 0161)), **`api-loop`** (the second overflow half, since 2026-11-27 when `api-ext` hit HTTP 413: UX runs, fresh-eyes runs, the UX scorecard, the timeline, UX captures, personas and test accounts, security proof, release kits and fine-tuning; since 2026-11-30, when `api` and `api-ext` went over their upload budgets again, also the live-site watch, store review, store reviews as reports, recipe connectors, the Sentry issue import and the Sentry intake settings (`/v1/admin/projects/:id/sentry/policy`, ADR 0076; both moved on to `api-ext` on 2026-12-04 for `api-loop`'s own budget), known holes in dependencies and repo clean-up (`repo-housekeeping.ts`, ADR 0051); since 2026-12-01, when the Sentry intake guard put `api` over again, also the codebase diagram and its public page (`repo-diagram.ts`; moved on to `api-more` on 2026-12-05 for `api-loop`'s own budget), reporter settings, info requests and the reporter outbox (`reporter-admin.ts`), and the Journey optimizer (`journeys.ts`, from `api-ext` when b5 put it within 17 KB of its budget; back in `api-ext` since 2026-12-24 for `api-loop`'s own budget); `api` forwards them) and **`mcp`** (Streamable HTTP MCP transport) — infrastructure, not agents.

---

## QA Coverage Suite

The QA Coverage Suite (`qa-story-runner`) is the primary agent orchestration
layer. It allows users to define user-story tests as NL prompts or full
Playwright scripts, schedule them via cron, and run them on three providers:

### Providers

| Provider | Where it runs | When to use |
|----------|---------------|-------------|
| `firecrawl_actions` | Firecrawl cloud (Deno-compatible, HTTP) | Default. No setup. Works for content verification and basic navigation. |
| `browserbase` | Browserbase cloud Chromium | Complex UI interactions. Requires a Browserbase API key — configure via **Settings → Web tools** in the admin console (stored in Supabase Vault; see [BYOK Providers](#byok-bring-your-own-key-providers)). |
| `local` | Operator's machine via CLI | Full Playwright access. Not schedulable via edge function. Use `mushi qa run <story-id>`. |

Pages of the operator's own apps that only a browser can read, and that no key covers, are opened once a day by the
`robot-pages` job of `e2e-realworld.yml` (ADR 0175, `qa-story-runner/browser-pages.ts`, `scripts/robot-pages.mjs`).

### Story lifecycle

```
User creates story (NL prompt or Playwright script)
  → stored in `qa_stories` table (schedule_cron default: '0 * * * *', hourly)
  → pg_cron fires qa-story-runner every minute
  → cron-matching gate: only run if story schedule aligns with current UTC time
  → enabled check: disabled stories are skipped entirely
  → rate-limit check: max 3 concurrent runs per project (MAX_CONCURRENT_PER_PROJECT)
  → BYOK key resolution (firecrawl / browserbase / openai from mushi_runtime_config)
  → execute via provider (inline HTTP or Browserbase REST)
  → write qa_story_runs (status, latency_ms, provider_session_url, assertion_failures)
  → write qa_story_evidence (screenshots, console logs, HAR, video, traces)
  → update qa_stories state columns (last_run_status, consecutive_failures, slack_failure_ts, last_notified_at)
  → qa_story_coverage_24h MV refreshed by separate pg_cron (every 15 min)
  → Slack notification policy (transition-aware):
      • pass→fail or error: post new Block Kit message to project's Slack channel (store thread ts)
      • consecutive failures: threaded reply with backoff (1st, 3rd, 10th, then daily)
      • fail→pass: threaded "recovered after N failures" message, state reset
  → dispatchPluginEvent('qa_story.failed' | 'qa_story.recovered') for fan-out to Discord, Teams, etc.
  → Discord: direct webhook post to project_settings.discord_webhook_url (no relay plugin required)
```

**Important correction (Jun 2026):** The `a2a-push-notify` agent is listed in the agent inventory but is NOT invoked on QA story failure. The previous `a2a_push_deliveries` insert in `qa-story-runner` and `notifyA2A` in `pdca-runner` were schema-mismatched and silently failing; they have been removed. QA failure notification now routes through the Slack Block Kit policy and `dispatchPluginEvent`.

### Manual run trigger

`POST /v1/admin/projects/:pid/qa-stories/:sid/run` (requires story to be enabled, returns 409 otherwise) inserts a `pending` run row and fire-and-forgets a call to the `qa-story-runner` edge function with `{ trigger: 'manual', story_id, run_id }`. The runner picks it up immediately.

### AI-assisted authoring

When a user triggers "Generate test from report" in the Reports page:
1. `test-gen-from-report` edge function generates a Playwright TypeScript test
2. A draft GitHub PR is opened
3. A `qa_stories` row is automatically created (provider: `local`, weekly cron)

---

## Code Health Ingest (Jun 2026)

`POST /v1/ingest/metrics` — CI-push endpoint that records host-app bundle sizes and god-file LOC
findings into `metric_series` (time-series) and `gate_runs` / `gate_findings` (the new
`code_health` gate). Uses the same `apiKeyAuth` middleware as all other SDK ingest routes.

| Payload key | Type | Description |
|---|---|---|
| `metrics[]` | `MetricPoint` | `{ metric_name, dimension?, value, ts? }` — prefix allow-list: `bundle.`, `code_health.` |
| `findings[]` | `CodeHealthFinding` | `{ rule_id, severity, file_path?, line?, message, suggested_fix? }` |

The admin console `/code-health` page reads the data back via `GET /v1/admin/code-health?project_id=`.

**yen-yen integration**: `scripts/scan-god-files.mjs` scans `apps/mobile/app`, `apps/mobile/components`, `apps/mobile/lib` for files over 2,000 LOC. `.github/workflows/bundle-budget.yml` posts bundle KB + scan findings when someone starts it by hand (`workflow_dispatch`). It does not run on a push to `main`, to save CI minutes, so the page can show older numbers: it names the date of its newest sizes and says so when they are older than 30 days. Requires `MUSHI_API_URL` + `MUSHI_INGEST_KEY` repo secrets on `kensaurus/yen-yen` (mint via Manage apps → New key, type SDK ingest; `scripts/setup-yen-yen-ingest-secrets.mjs` automates Playwright + `gh secret set`).

---

## Security proof, release kits, store media (Plan 025 P4–P6)

ADR [0074](./docs/adr/0074-security-proof-release-kits-and-store-media.md). All routes are in `api-loop` (`api` forwards them).

- **Security proof.** The host's CI runs `docs/templates/mushi-security.yml` (copy kept byte-identical in `_shared/security-workflow.ts`): OSV-Scanner + Gitleaks every PR, `claude-code-security-review` opt-in on trusted authors only, ZAP + Nuclei weekly. Results go to `POST /v1/security/results` (project key, `mcp:write`; `isNonSdkKeyPath` keeps it off the SDK heartbeat) → `security_scan_runs` / `security_scan_findings`, reports with source `security_scan`. Mushi never runs a scanner or hosts Semgrep/opengrep rules. A release's proof reads `releases.commit_sha` (`computeProof` in `_shared/security-proof.ts`); a lane that never ran is never green.
- **Release kit.** `release_kits` / `release_kit_assets`, bucket `release-kits`. Screenshots are copied from `ux_baselines` (Plan 025 P1), else from `ux_surfaces` thumbnails in the release's window, else from each screen's newest scorecard or UX run (never a branch capture). `mushi-ux clips` uploads opt-in, capped WebM clips. `export_release_kit` returns a signed `manifest.json` in lazycow's `lazycow.release-kit` v1 format (type copied in `_shared/lazycow-release-kit.ts`, schema copy validated in `release-kit.test.ts`) for lazycow `make_product_video({ kitUrl, preset })` (`docs/integrations/lazycow-release-kit.md`). Mushi never renders video.
- **App videos.** `project_videos` (`api/routes/project-videos.ts`, `_shared/project-videos.ts`): finished videos kept with the app, no release needed, sent by Lazycow Studio and shown at `/releases?view=videos`. Same bucket as the kit, under `<project>/videos/`; at most 60 ready videos an app; the same `sha256` is never stored twice. **Connect Lazycow** mints a `videos:write` key (label "Lazycow videos") and packs it into one `mushi1.` code (`apps/admin/src/lib/lazycowConnect.ts`). **Compare voices:** `project_video_voices` (`_shared/project-video-voices.ts`) keeps the samples Lazycow sends for a video's `ref` (base64 MP3s in the row, never logged) and the voice a person picked; Lazycow reads `/videos/voices/picks`.
- **Store media.** ASC `upload_screenshots` / `upload_app_preview`, Play `upload_listing_images` / `set_promo_video`, only through `connector_actions` approval (`request_store_media_upload` asks; a person approves and runs in the console). Every asset is pinned by SHA-256 and re-hashed in `act()`. The uploaders live in `_shared/connectors/store-media-act.ts` and run only from `POST …/kit/store-upload/:actionId/execute` (api-ext), which injects them as `ctx.storeMedia`; the generic org execute route refuses those actions unclaimed (`USE_RELEASE_KIT`), keeping the code out of the size-capped `api` bundle. Tests use fixtures only; no live store call.

---

## BYOK (Bring Your Own Key) Providers

Project-level API keys are stored encrypted in the `byok_keys` table via
Supabase Vault (`vault_store_secret` / `vault_get_secret` helpers). The unified
`resolveLlmKey(provider, projectId)` function in `_shared/byok.ts` tries, in
order: the project's own `byok_keys` rows, the legacy
`project_settings.byok_<provider>_key_ref` column, its organization's shared
rows (ADR 0023), the universal rows of its organization's owners (ADR 0031),
then the environment variable. A row has exactly one owner (`project_id`,
`organization_id` or `owner_user_id`); new console keys default to universal.

Keys are managed self-service in the admin console. **Settings → AI keys**
(`ByokPanel`) lists the key pool for every slug below and adds keys through
`POST /v1/admin/byok/keys`. **Settings → Web tools** holds the Firecrawl and
Browserbase panels, which also carry their crawl settings, through
`/v1/admin/byok/firecrawl` and `/v1/admin/byok/browserbase`. The legacy
single-key route `PUT /v1/admin/byok/:provider` still accepts `anthropic`,
`openai`, `firecrawl` and `browserbase`.

| Slug | Settings UI | Used by |
|------|-------------|---------|
| `anthropic` | AI keys | `test-gen-from-report`, `fix-worker`, `judge-batch` |
| `openai` | AI keys | `test-gen-from-report`, `inventory-propose`, fine-tune jobs |
| `openrouter` | AI keys | OpenAI-compatible LLM calls routed through OpenRouter |
| `cursor` | AI keys | Cursor Cloud agent dispatch (`_shared/agent-adapters.ts`, `story-mapper`) |
| `supabase` | AI keys | Personal access token for `backend-drift-scanner` and the schema-repair diagnostic |
| `firecrawl` | AI keys or Web tools | `qa-story-runner` (firecrawl_actions provider), `story-mapper` |
| `browserbase` | AI keys or Web tools | `qa-story-runner` (browserbase provider), `story-mapper` |

Bedrock fine-tuning is not a BYOK slug: it reads `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY` and `BEDROCK_ROLE_ARN` from the edge environment and
needs `MUSHI_BEDROCK_FINETUNE_ENABLED=1`.

---

## Adding a New Agent

1. Create `packages/server/supabase/functions/<name>/index.ts`
2. Import `withSentry` wrapper and `getServiceClient`
3. Register `requireServiceRoleAuth` for cron-triggered functions
4. Add to `packages/server/supabase/config.toml` if needed
5. Deploy: `npx supabase functions deploy <name> --no-verify-jwt`
6. Add a cron if needed via `SELECT cron.schedule(...)` or a migration
7. Update this file and `docs/execplans/PLANS.md`

---

## TDD / PDCA Story Engine

The TDD engine combines story discovery, automated test generation, and PDCA-driven improvement into a closed loop:

```
Live App URL
  → story-mapper (Firecrawl/Browserbase crawl → Claude drafts user stories)
  → inventory_proposals (source='live_crawl', reviewed in Discovery tab)
  → Accept proposal
  → [Per story] test-gen-from-story (Claude → Playwright spec + Firecrawl YAML)
  → qa_stories (source='test_gen_from_story', approval_status by automation_mode)
  → [Review/Approve in Robot tests page or CLI/MCP]
  → qa-story-runner executes on schedule
  → Failures → pdca-runner (mode='qa_story_improve')
  → Improved qa_stories (source='pdca', parent_story_id chain)
  → A2A notification if configured
```

### Automation Modes

| Mode | Behavior |
|------|----------|
| `auto` | Generated tests enabled immediately, no human review |
| `review` | Test created with `approval_status='pending_review'`, shown in the Robot tests queue |
| `approve` | Same as review — alias for explicit human approval workflow |

### Key Tables

| Table | Purpose |
|-------|---------|
| `story_map_runs` | Tracks live crawl jobs (pending → running → completed/failed) |
| `inventory_proposals` | Stores drafted inventory.yaml; `source` column: `passive_discovery` / `live_crawl` / `manual` |
| `qa_stories` | Test scripts; notable columns: `source`, `approval_status`, `automation_mode`, `origin_story_node_id`, `parent_story_id`, `pdca_iteration`, `target_url`, `last_run_status`, `consecutive_failures`, `slack_failure_ts`, `last_notified_at` |

### CLI Quick Reference

| Group | Commands |
| --- | --- |
| **Setup & account** | `mushi init`, `mushi setup`, `mushi connect`, `mushi login`, `mushi upgrade`, `mushi reset` (deletes nothing: says where an owner or admin deletes an app in the console), `mushi whoami`, `mushi status`, `mushi doctor`, `mushi ping`, `mushi test` (synthetic report through ingest), `mushi migrate` (suggests a migration guide), `mushi completion`, `mushi nudge`, `mushi profile list/current/use` |
| **Project & deploy** | `mushi project`, `mushi config`, `mushi deploy check`, `mushi selfhost up/doctor`, `mushi index`, `mushi sourcemaps upload`, `mushi audit`, `mushi radar scan/show`, `mushi recipe init/check/show/sources/change`, `mushi store pull/reviews/reviews-pull/reviews-set`, `mushi repo digest/cleanup/diagram`, `mushi code-health show/stats`, `mushi design settings/set/dispatch-findings`, `mushi widget show/set` (the bug widget look, ADR 0068) |
| **Reports & lessons** | `mushi reports list/show/search/triage/file/…`, `mushi lessons list/show`, `mushi sync-lessons`, `mushi feedback board`, `mushi sentry import`, `mushi outbox list/edit/release/discard` |
| **Journeys** | `mushi journeys`, `mushi journeys scan`, `mushi journeys record` |
| **Fixes & releases** | `mushi fix`, `mushi fixes tail/refresh-ci/rerun-ci/merge/review/verify`, `mushi work` (a local Cursor CLI agent; you push and open the PR; `--followups` fixes Opus "fix first" findings on those PRs, and on cloud-agent PRs while cloud follow-ups are off), `mushi work --daemon` and `mushi worker install/status/revoke` (a local worker the console steers, ADR 0048; lanes fix reports, run follow-ups, resolve merge-queue conflicts (ADR 0049), audit the code (ADR 0050) or run skill-run rounds; any claiming lane also runs the first-time user tests the console queues, ADR 0053 amendment), `mushi console watch <reportId>`, `mushi releases draft/list/show/edit/publish/delete/stats/auto-release/calendar` |
| **QA / TDD** | `mushi qa stories/runs/run`, `mushi tdd gen/pending/approve/improve/run`, `mushi stories map`, `mushi ux discover/login/run/open` (local UX loop, `@mushi-mushi/ux`, ADR 0020), `mushi ux-runs list/show/file` |
| **Skills / pipeline** | `mushi skills list/show/sync`, `mushi pipeline start/watch/checkin` |
| **CI runners** (ADR 0033, 0037, 0047) | `mushi runner status/compare/bill/placement show/preview/request/revert/fix/fix-status/heartbeat/hooks install/key/add/audit` |
| **Verified merge** (ADR 0035) | `mushi verify workflow` (the `mushi-verify` workflow for your repo; a fix's gates: `mushi fixes verify`) |
| **Integrations** | `mushi integrations list/test`, `mushi slack status/test`, `mushi keys list/add/spend-down`, `mushi connectors list/status/actions` |
| **Portfolio** (account-level key) | `mushi portfolio show/findings/resources/groups`, `mushi funnel show/set/growth/daily`, `mushi accounts list/add/edit/remove/export/domain`, `mushi spend show/import/remove` |
| **Billing** | `mushi usage`, `mushi billing status/cap`, `mushi budgets show/autofix` |

```bash
# ── Integrations ──────────────────────────────────────────────────────────
# List all configured integrations and their health status
mushi integrations list

# Run a health probe for a specific integration
mushi integrations test slack
mushi integrations test sentry
mushi integrations test github

# ── Slack ─────────────────────────────────────────────────────────────────
# Check whether Slack is connected
mushi slack status

# Send a test Slack message to verify the channel works
mushi slack test

# ── QA Stories ────────────────────────────────────────────────────────────
# List all QA stories and their last run status
mushi qa stories

# Show recent runs for a story (with error heads)
mushi qa runs <story-id>

# Manually trigger a QA story run
mushi qa run <story-id>

# ── Doctor checks ─────────────────────────────────────────────────────────
# Full pre-flight + server + QA story health check
mushi doctor --qa-stories

# ── TDD / Story mapping ───────────────────────────────────────────────────
# Map user stories from live app
mushi stories map --url https://your-app.com --wait

# Generate Playwright TDD test from a story
mushi tdd gen user-login --mode review

# Review pending tests
mushi tdd pending

# Approve a generated test
mushi tdd approve <qa-story-id>

# Trigger PDCA improvement on failing tests
mushi tdd improve

# Manage API key pool
mushi keys list
# Prefer the env var so the key is not captured in shell history:
MUSHI_BYOK_KEY=sk-ant-... mushi keys add --provider anthropic --label "Backup key"

# ── Fix lifecycle (dispatch → CI → merge) ─────────────────────────────────
mushi fix <reportId> --agent cursor_cloud --wait
mushi fixes tail --report-id <reportId>
mushi fixes refresh-ci <fixId>
mushi fixes merge <fixId>              # squash-merge PR + mark report Fixed (refuses an Opus "hold"; overrides happen in the console)
mushi fixes review <fixId> --show      # the Opus review of the PR (ADR 0030)
mushi fixes verify <fixId> [--rerun]   # the verified-merge gates for the PR head (ADR 0035)
mushi verify workflow --out .github/workflows/mushi-verify.yml  # the fail-to-pass workflow

# ── Diagnoses usage + billing ─────────────────────────────────────────────
mushi usage                            # diagnoses used / limit / cap for this period
mushi billing status                   # full billing summary (plan, usage, cap, overage)
mushi billing cap                      # show current spend cap
mushi billing cap 100                  # set $100/mo hard spend cap
mushi billing cap 0                    # a fixed bill: pause at the included diagnoses
mushi billing cap default              # back to the plan's own cap
```

### MCP Tools

Full catalog: **162 tools** in [`packages/mcp/src/catalog.ts`](packages/mcp/src/catalog.ts) — generated docs at [`apps/docs/content/sdks/mcp-tools.mdx`](apps/docs/content/sdks/mcp-tools.mdx). Vibe-coder incident loop: [`apps/docs/content/quickstart/incident-loop.mdx`](apps/docs/content/quickstart/incident-loop.mdx) (`get_fix_context` → prompt `summarize_report_for_fix`).

To fix a bug with these tools: `triage_next_steps` names the worst open one, `get_fix_context` returns its diagnosis and the fix prompt, `transition_status` closes it with what fixed it. `reply_to_reporter` and `get_report_timeline` are off by default; `enable_toolset` turns them on (`fixes` and `triage`). Look here (or call `find_tools`) before you write a script against the API.

Core MCP tools (`mcp:read` scope): `get_recent_reports`, `get_report_detail`, `get_fix_context`, `query_lessons`, `list_lessons`, `list_qa_story_runs`, `get_qa_story_run`

Notification tools (`mcp:write` scope): `test_notification_channel`

Journey optimizer tools: `get_journeys` (`mcp:read`), `scan_site_journeys` and `record_journeys` (`mcp:write`).

Usage / billing tool (`mcp:read` scope): `get_usage` — diagnoses used / limit / spend cap for the current period.

TDD MCP tools: `map_user_stories`, `get_map_run_status`, `generate_tdd_from_story`, `improve_qa_story`,
`run_qa_story`, `list_byok_keys`, `add_byok_key`, `list_pending_review_stories`, `approve_qa_story`

**New in Jun 2026 Slack overhaul:**
- `list_qa_story_runs` — recent runs for a story with error heads
- `get_qa_story_run` — full run detail with screenshots and assertion failures
- `test_notification_channel` — send a test ping to verify Slack or Discord is wired up

---

## Agent skills shipped from this repo

`skills/` is the only hand-edited copy of the Mushi Mushi agent skills (ADR
0060, "Skills: one source"). `npx skills add kensaurus/mushi-mushi` installs
from it:

| Skill | Covers |
|-------|--------|
| `mushi-mushi` | Start here: the loop, and which skill to use next |
| `mushi-setup` | Wizard install, sign-in, MCP wiring |
| `mushi-triage` | Evidence → diagnosis → fix here or `dispatch_fix` |
| `mushi-debug` | Pass/fail health check, then targeted debugging |
| `mushi-test` | Story mapping, generated tests, end-to-end smoke test |
| `mushi-sdk-upgrade` | `mushi-mushi` 1.x, scoped `@mushi-mushi/*`, the 0.x launcher rule |
| `mushi-check-live-app` | The free Production Check for a live site |

The Cursor plugin (`packages/cursor-plugin/skills/`) and the Claude Code
plugin (`plugins/mushi-debugger/skills/`) ship generated copies. Edit
`skills/<name>/SKILL.md`, run `pnpm sync:skills`, and commit the copies;
`pnpm check:skills` (pre-commit and CI) fails on drift, and also when the
Connect pages' `CONNECT_SKILLS.skillNames` disagree with `skills/`. Never add
a `skills` field to `.claude-plugin/marketplace.json`: the skills CLI would
then list every skill twice.

## Skill-Driven Triage Pipelines

The Skill Pipeline feature (Jun 2026) integrates the [kenji skills / skills.sh](https://github.com/kensaurus/skills) agent-skill ecosystem into Mushi as a first-class pipeline concept.

### Architecture

```
git repo skills/SKILL.md
  → skill-sync edge fn (daily cron + manual POST)
  → agent_skills catalog (pgvector embeddings)
  → classify-report Stage 2 (recommended_skills on reports)
  → api/routes/skills.ts
  → skill_pipeline_runs + step_runs (Realtime)
  → Console SkillPipelinesPage (React Flow, live updates)
  → CLI: mushi skills / mushi pipeline
  → MCP tools (list_skills, start_skill_pipeline, …)
  → plugin-cursor-cloud (cloud mode auto-dispatch)
```

### Execution Modes

| Mode | Description |
|------|-------------|
| `handoff` | Composes a "run packet" (skill instructions + report context) for the dev's local Cursor agent via CLI/MCP |
| `cloud` | Each step dispatches a Cursor Cloud agent run via the existing plugin; step status streams to the console |

### Read-only audit steps (Dec 2026)

A step whose skill only reads is a **read-only step**. That covers `audit-*` and `plan-*` slugs, catalog category `audit` or `plan`, and runs started through the audit route. It never takes the draft-PR dispatch above.

- `agent-status-poll` starts it with `startReadOnlyAgent`: `autoCreatePR` false plus the read-only rules. A run that lists a pull request fails the step.
- **Who pays:** the pool account chosen on the run (`skill_pipeline_runs.cursor_key_id`, through `resolveChosenCursorKey`), otherwise the app's next pool account (`cursorKeyForNewWork`). The Integrations key never pays.
- **Model:** the role router's `plan` pick on that account (`pickRoleModel`), recorded in `model_router_decisions` (`fix_attempt_id` null; the step keeps `router_decision_id`).
- **Output:** the agent's final answer is kept in `skill_pipeline_step_runs.output`, up to 60,000 characters.
- **Payer guard:** left to Mushi Mushi, only an active pool account with spend-down on pays; `cursorKeyForNewWork` can fall back to any pool key, so its pick is checked and passed over for a router account otherwise. A named payer must be exactly that key and active. A key with spend-down off pays only when a person named it, never an agent account (`MUSHI_AGENT_USER_IDS`). A pick priced on another account starts nothing.
- **The router learns refusals per skill:** each decision records `skill_slug`, and `audit_outcome` is written when the step ends (`classifyAuditAnswer`):

  | Outcome | Meaning | Counts as |
  |---------|---------|-----------|
  | `accepted` | findings, or an answer that is not a refusal | success |
  | `refused` | no findings plus refusal text | failure; the step fails and keeps its answer |
  | `empty` | a clean audit with no findings | no evidence |
  | `failed` | the run failed or timed out | failure |

  `pickRoleModel({ skillSlug })` adds that skill's arm to the plan role's outcomes (`_shared/model-router-skill-arm.ts`). Thompson sampling then stops drawing a model that refuses the skill and lets it recover as it answers. No model is listed anywhere. Migration `20261217151000_router_skill_arm.sql`.
- **Pool hint:** each audit pick passes `poolHint`, the pool on the paying key furthest behind pace. This is the screens loop's rule: need = (cap − used) ÷ hours to reset, and a pool within 0.5 of its cap is out. With no reading there is no hint. If no model qualifies on the hinted pool, the pick runs again without the hint.
- **Verification:** `POST …/audit-pipelines { verifyRunId }` checks that run's stored answer instead of auditing afresh.
  - The route derives `avoidFamily` from the audited run's model, never from the caller.
  - The router never picks that family, for any role. A saved setting or override from that family is skipped.
  - With no candidate outside that family, the step fails with that reason; it never falls back to a same-family pick.
  - The decision's arm is `verify:<skill>`.
  - Migration `20261217170000_audit_verify_runs.sql`.
- **One repo a run:** an audit reads one linked repo, at one commit for all its steps.
  - `POST …/audit-pipelines { repoId }` names it (`project_repos.id` of that app; any other id is a 400 `REPO_NOT_LINKED`). Left out, it is the primary repo. A verification reads the repo and commit of the audit it checks.
  - The run keeps `audit_repo_url`, `audit_repo_sha` and `audit_uncovered_repos` (the app's other linked repos). Each stored answer starts with a line that names them, so an audit of one repo never reads as an audit of the whole app.
  - When GitHub does not give the commit, the run reads the default branch and the line says the commit was not recorded.
  - Migration `20261218140000_audit_repo_choice.sql`.
- **Write steps** keep today's behaviour. A write step after a read-only one goes through the plugin dispatch.
- **Code:** `_shared/skill-audit-steps.ts` (pure) and `_shared/skill-audit-steps-db.ts`. Migration `20261217150000_skill_pipeline_readonly_steps.sql`.

| Route | Auth | Purpose |
|-------|------|---------|
| `POST /v1/admin/projects/:id/audit-pipelines` | `jwtAuth` (console or agent account), non-viewers, 4 per app an hour | `{ skills?, cursorKeyId?, focus? }` starts a cloud run of read-only steps. The default is the catalog's `audit-security`, `audit-ux-journeys`, `audit-performance` and `audit-accessibility`. A payer the app cannot use, or the Integrations key, returns **409 `ACCOUNT_CANNOT_PAY`** and nothing is written. Served by `api-repo`. |

### CLI Quick Reference

```bash
# Skill catalog
mushi skills list [--category workflow] [--search "fix bug"]
mushi skills show workflow-fix-and-ship
mushi skills sync [--source-id <id>]

# Pipeline runs
mushi pipeline start <reportId> --skill workflow-fix-and-ship [--mode cloud]
mushi pipeline watch <runId-or-prefix>
mushi pipeline checkin <runId-or-prefix> --step 0 --status passed [--notes "Fixed null check"]
```

### MCP Tools (Jun 2026 Skill Pipelines)

Skill tools (`mcp:read` scope): `list_skills`, `get_skill`

Pipeline tools (`mcp:write` scope): `start_skill_pipeline`, `get_pipeline_run`, `checkin_pipeline_step`

### Key Tables

| Table | Purpose |
|-------|---------|
| `skill_sources` | Allowlisted git repos whose SKILL.md files are synced |
| `agent_skills` | Skill catalog, server-read only; an app reads its own team's sources and the curated `kensaurus/skills` pack (`skillScope`, ADR 0154); one row per SKILL.md; carries pgvector embedding for Stage 2 semantic recommendation |
| `skill_pipeline_runs` | One run per "attach skill to report" action; stores `context_packet`, `mode`, `status` |
| `skill_pipeline_step_runs` | One step per skill in the chain; Realtime-enabled for live console updates |

### Guardrails

- **Allowlist only**: `skill-sync` only fetches from `skill_sources.repo_slug` rows (no arbitrary URL ingestion), a private repo only when the app's own GitHub connection can read it
- **Secret-pattern scan**: every SKILL.md body is scanned for leaked keys/tokens before upsert
- **Description length**: enforced at ≤ 1024 chars per Agent Skills spec
- **Packet budget**: `context_packet` is capped at 40,000 chars (configurable in `_shared/skill-packet.ts`)
- **Rate limit**: pipeline starts are limited per project (enforced in `api/routes/skills.ts`)
- **Air-gap**: skill content flows *into* LLM prompts only — never executed against raw user strings

---

## Console merge loop (Jun 2026)

User-confirmed PR merge from the admin console or CLI — closes the gap between
"draft PR open" and report **Fixed** without requiring a manual GitHub merge +
webhook.

### Endpoints

| Route | Auth | Purpose |
| ----- | ---- | ------- |
| `POST /v1/admin/fixes/:id/merge` | `adminOrApiKey(mcp:write)` | Merge PR on GitHub + `finalizeFixMerge()` |
| `POST /v1/admin/fixes/:id/refresh-ci` | `adminOrApiKey(mcp:write)` | On-demand `ci-sync` for check-run badge |

Shared logic: `_shared/fix-merge.ts` (`mergeGithubPullRequest`, `finalizeFixMerge`).

**Review gate (ADR 0030).** Every request merge goes through
`_shared/gated-merge.ts` (this route, the console's generic PR merge, the
UX-run merge and the SDK-upgrade merge; a test fails on any other caller of
GitHub's merge). It reads the PR and keys on GitHub's current `base.repo`, so
the repo must be one of the project's repos (403 `REPO_NOT_IN_PROJECT`; 409
`REPO_RENAMED` when only its old name is connected); PR URLs are stored
canonical (`canonicalPrUrl`, 400 otherwise). It refuses a PR (found by
`fix_reviews.repo_id` or `repo`, + `pr_number`, across all projects, and PATCH
cannot rewrite a fix's PR once set) whose
latest completed Opus review (`fix_reviews`,
written by `agent-pr-review`) says `hold`, with 409 `REVIEW_HOLD`: also while
a re-review runs and on newer commits (a re-run never clears a verdict). Only
a console session of a non-viewer overrides, with `override: true` and an
`overrideReason` (audited); API keys (CLI, MCP) get 403
`OVERRIDE_NEEDS_CONSOLE`. GitHub merges only the head SHA the gate saw (409
`HEAD_MOVED` otherwise); a failed review read is a 503. `fix_first` merges; no
review merges as before and reports "Not reviewed"; a verdict about an older
commit reads "stale"; while a fix's first review runs, an API key gets 409
`REVIEW_PENDING` and a console user confirms first. `POST /v1/admin/fixes/:id/review` re-runs a review
(non-viewers, 3 an hour per fix, 409 while one runs; a hold on its own
commit only from the console) and a PR push
(`pull_request.synchronize`) re-queues it; the verdict rides on
`GET /v1/admin/fixes/:id/timeline` (`data.review`, MCP `get_fix_timeline`).
CLI: `mushi fixes review`.

### Draft → ready → merge

1. `fix-worker` opens a **draft** PR and queues its Opus review. `agent-pr-review`
   calls `markPullRequestReady()` (GraphQL — REST `draft: false` is unreliable)
   when the review says merge on the PR's head (ADR 0047). Repos that skip CI on
   drafts then run their checks. If the repo does not skip CI on drafts, CI already
   ran on the draft.
2. Console/CLI merge calls `mergeGithubPullRequest()` which re-readies if still draft.
3. GitHub squash-merge (default) → webhook or inline `finalizeFixMerge()` sets
   `merged_at`, report → `fixed`, reporter notification, `fix.applied` plugins.

### CLI

```bash
mushi fixes refresh-ci <fixId>
mushi fixes merge <fixId> [--method squash|merge|rebase]
mushi fixes review <fixId> [--show]
```

Admin UI: `MergeFixPreflight`, `FixCiFeedback`, `pickPrimaryFixAttempt()` in
`apps/admin/src/lib/mergeFix.ts`.

---

## Fix role router (ADR 0140, Dec 2026)

Behind the release flag `fix_role_router` (ring 0, operator apps). Each Cursor fix has three roles,
each with a model an optimiser picks; nothing in code names a model.

| Piece | Where | What |
| --- | --- | --- |
| The math (pure) | `_shared/model-router.ts` | Bandit with knapsacks: argmax θ − λ·c; θ Thompson from weak benchmark priors plus our outcomes; λ = max(λ_opp best p̂/c, λ_pace dual pacing), never 0; unpriced = dearest known cost; Pareto pruning; write cascade; plan bandit per report kind; review F-beta by risk tier; reviewer never the writer's family |
| Reads / writes | `_shared/model-router-db.ts`, `model-router-meter.ts` | Live GET /v1/models (cached a day), `model_router_priors`, `model_router_outcomes()`, accounts the router may spend (spend-down on), `model_router_decisions`, meter-delta cost |
| Plan step | `_shared/fix-plan-phase*.ts`, `fix-worker`, `agent-status-poll` | Read-only planner first (`fix_attempts.fix_plan`); the poller starts the writer with the plan (or without one after 20 min, and says so) via `_shared/cloud-writer-start.ts` |
| Review on Cursor | `_shared/cursor-review*.ts`, `agent-pr-review` | Read-only reviewer on the PR head, same verdict schema; runs with no AI key too; API review on failure (`fix_reviews.review_path`) |
| Review worth per tier | `_shared/model-router-harm.ts` | V_tier from merged fixes per risk tier that regressed, were reverted or reopened within 30 days (pseudo-count 20, V = 1 under 30 outcomes, floor 1) |
| Follow-ups | `review-followup` (`routeFollowupWriter`) | A follow-up's model is a `write` pick on its own payer and the fix's spend-down pool; a person's follow-up model wins |
| Console | `GET/PUT /v1/admin/projects/:id/fix-roles` (api-repo), `FixRoleModels.tsx` | Plan / Write / Review pickers, Auto by default, last pick and why |

Overrides: the dispatch's `model_override` > `project_settings.fix_{plan,write,review}_model` > the
optimiser; `fix_plan_mode` forces the plan step on or off. Spend-down passes `spend_down_pool` and the
optimiser picks within it. `cursor_default_model` is the writer's fallback when the router cannot pick.

## One package for users (ADR 0060, Nov 2026)

Users install ONE package: `npm install mushi-mushi`, then import from
`mushi-mushi` (browser SDK), `mushi-mushi/react`, `/vue`, `/svelte`,
`/angular`, `/node` (+ `/node/express`, `/fastify`, `/hono`), `/core`,
`/headless`, `/i18n`, `/otel`, `/test-utils`. `npx mushi-mushi` still runs
the wizard (bin = `packages/launcher/dist/bin.js`). React Native
(`@mushi-mushi/react-native`) and Capacitor (`@mushi-mushi/capacitor`) stay
scoped; the wizard installs them itself.

- Every install snippet a user sees (console, docs, README, CLI, emails) uses
  `mushi-mushi`. Scoped names stay only for React Native, Capacitor,
  self-host packages and "already on `@mushi-mushi/*`? it keeps working".
- Code that reads a host's dependencies recognises `mushi-mushi` next to the
  old `@mushi-mushi/*` names (CLI `isMushiSdkPackage`, server
  `isMushiPackageName` / `UPGRADEABLE_PACKAGES`). Never a bare
  `startsWith('@mushi-mushi/')` check for "is the SDK installed".
- `packages/launcher` must never depend on an adapter package: the adapters
  are devDependencies bundled into their entry, so npm never auto-installs
  their required framework peer.

## One-click SDK Install & Upgrade (Jun 2026)

Extends the "one-click MCP install" to **SDK/CLI install and upgrades**. The
headline capability is a **"Create Upgrade PR"** that opens a reviewed GitHub PR
bumping `mushi-mushi` and `@mushi-mushi/*` in the connected repo, reusing the existing GitHub App
+ draft-PR machinery.

### Architecture

```
Console "Create Upgrade PR" button
 → POST /v1/admin/projects/:pid/sdk-upgrade (sdk-upgrade route)
 → insert sdk_upgrade_jobs (queued)
 → waitUntil → invoke sdk-upgrade-worker
 → worker: resolveProjectGithubToken + Contents API + computeBumpPlan
 → createPrFromFiles (_shared/github-pr.ts) → draft PR → markReady
 → pr_url stored in sdk_upgrade_jobs
 → GET /stream SSE polling → Console status chip → PR link
```

### New API routes

| Route | Auth | Description |
| ----- | ---- | ----------- |
| `POST /v1/admin/projects/:pid/sdk-upgrade` | `adminOrApiKey(mcp:write)` | Enqueue upgrade job; fire-and-forget worker |
| `GET /v1/admin/projects/:pid/sdk-upgrade/:id` | `jwtAuth` | Poll job status (console JWT) |
| `GET /v1/admin/projects/:pid/sdk-upgrade/:id/stream` | `adminOrApiKey(mcp:read)` | SSE status stream |

### New tables

| Table | Purpose |
|-------|---------|
| `sdk_upgrade_jobs` | Tracks upgrade PR jobs; columns: `id, project_id, requested_by, status, pr_url, pr_number, branch, commit_sha, plan jsonb, error, timestamps`. RLS: service-role only. |

### Shared modules

| File | Role |
|------|------|
| `_shared/sdk-upgrade-plan.ts` | Pure `computeBumpPlan(pkg, latestVersions)` — mirrors CLI's `planUpgrade()` guards. Never replaces `workspace:` / `file:` / git specifiers. Always uses live npm registry at PR time. |
| `_shared/github-pr.ts` | Generic `createPrFromFiles()` + `ghFetch` / `ghFetchOptional`. Shared by `fix-worker` and `sdk-upgrade-worker`. |

### Frontend surfaces

| Surface | Location | What it adds |
|---------|----------|-------------|
| `ConnectPage` | `apps/admin/src/pages/ConnectPage.tsx` (route `/connect`) | Unified hub: **ConnectStudio** hero (3 lanes: MCP one-click, CLI, Skills) + GitHub connect → SDK install → Update center with "Create Upgrade PR" |
| `ConnectStudio` | `apps/admin/src/components/connect/ConnectStudio.tsx` | Higgsfield-style "pick your client → connect in one click" hero. 9-client picker + 3 lanes (MCP / CLI / Skills). Collapses old activation/snapshot/provenance strips into a single collapsible "Connection status" disclosure. |
| `ClientConnectButton` | `apps/admin/src/components/ClientConnectButton.tsx` | Registry-driven install button: handles deeplink (opens IDE), config-json, cli-command, and remote-url methods. Mints a per-project key before building the artifact. |
| `MCP_CLIENTS` registry | `packages/mcp/src/clients.ts` | Pure shared registry of all 9 AI clients (Cursor, VS Code, VS Code Insiders, Windsurf, Cline, Claude Code, Claude Desktop, Zed, Any). Consumed by both the admin console and the public docs `/connect` landing — single source of truth so the two never drift. |
| Public Connect landing | `apps/docs/app/connect/page.tsx` | Public Higgsfield-style landing at `/connect` on the docs site. Same 3-lane picker but with placeholder keys + "Sign in to mint & one-click install" CTA. Registered in docs nav. |
| `SdkUpgradeCTA` | `apps/admin/src/components/SdkUpgradeCTA.tsx` | Primary "Create Upgrade PR" button (when `projectId` supplied + GitHub connected); copy-cmd fallback always present |
| `SdkUpgradeBanner` | `apps/admin/src/components/dashboard/SdkUpgradeBanner.tsx` | Dashboard nudge when active project SDK is outdated/deprecated |
| `useSdkUpgrade` | `apps/admin/src/lib/useSdkUpgrade.ts` | React hook mirroring `useDispatchFix`: POST → SSE stream with poll fallback |

### sdk_versions catalog sync

The `sdk_versions` catalog is kept fresh via two paths:
1. **publish-time** — `release.yml`'s `catalog-sync` job calls
   `sdk-versions-cron` after Changesets publishes, authenticated by a GitHub
   Actions OIDC token (audience `mushi-sdk-catalog`) that
   `_shared/github-oidc.ts` pins to `release.yml` on `master` in this repo by
   numeric repository and owner id. No Supabase key is in the workflow. The
   published list rides along as a compare-only `expected` hint: the function
   still reads npm itself (with its major-jump quarantine) and answers 202
   while npm `latest` lags, so the job retries, then only warns.
2. **daily cron** — `sdk-versions-cron` edge function (02:30 UTC, service-role
   bearer) queries the npm registry for every `@mushi-mushi/*` package and
   upserts the latest stable version. Backstop for publish-time sync failures.

---

## Native CI Secrets Diagnostic & Auto-Write (Jun 2026)

For Capacitor, Expo, and React Native apps, the Mushi SDK environment variables
(`NEXT_PUBLIC_MUSHI_PROJECT_ID`, `NEXT_PUBLIC_MUSHI_API_KEY`,
`NEXT_PUBLIC_MUSHI_API_ENDPOINT`) must be **baked into the native bundle at
compile time** — Next.js inlines `NEXT_PUBLIC_*` vars at build time and they
cannot be injected at runtime. A missing secret silently disables `initMushi()`
and the lime feedback banner never appears in the downloaded store app.

### Detection

`GET /v1/admin/projects/:id/sdk-diagnostics` returns a fused verdict combining:
- **Authoritative**: repo Actions secrets/variables are listed via the stored GitHub
  token and compared against the required names from `projectMushiEnv` (per-project
  var map). Missing name → definitive `ci-secret-missing` verdict.
- **Telemetry fallback** (no GitHub token): scans `project_api_keys.last_seen_origin`
  / `last_seen_user_agent`; flags `native-never-seen` when web/server heartbeats
  exist but no `capacitor://` / `okhttp` / `CFNetwork` origin appears.

Response shape: `{ status, platformHint, endpointMatches, bannerEnabled, launcherMode,
requiredVars, presentVars, missingVars, lastSeenAt, recommendedFix, repoUrl, hasGithubToken }`.

### Auto-write

`POST /v1/admin/projects/:id/sync-ci-secrets` — the one-click operation:

1. Resolves repo from `project_repos` (primary row).
2. Resolves token via `resolveProjectGithubToken`.
3. Mints a project-scoped `report:write` key labelled `ci-auto:<repo>`; deactivates
   prior `ci-auto:*` keys (idempotent-by-name — avoids key sprawl).
4. Writes each required var via sealed-box encryption (libsodium `crypto_box_seal` +
   GitHub `PUT .../actions/secrets/{name}`) or plain `PUT .../actions/variables/{name}`.
5. Logs audit event; returns `{ ok, written, skipped, failed }`.

### GitHub App vs PAT permission boundary (critical for agent implementers)

The **Mushi GitHub App** has `Contents`, `Pull requests`, `Actions`,
`Actions variables` and `Workflows` write (variables since 2026-10-30, ADR 0037
amendment), and only **read** on `Actions secrets`. It does **not** have
`Actions secrets: write`. This means:

- Auto-write works **only** when a **fine-grained PAT** with
  `Actions secrets: Read and write` is stored in the project's GitHub connection
  settings (`project_settings.github_installation_token_ref`).
- When the GitHub App installation token is used and lacks the secrets scope,
  GitHub returns HTTP 403. The backend detects this and returns:
  `{ ok: false, error: { code: "GH_SECRETS_FORBIDDEN" }, fallback: { commands, envBlock } }`.
- The console `SdkNativeConnectivityCard` surfaces this as an inline warning with
  explanatory text and auto-expands the guided fallback (copy-paste `gh secret set`
  commands + CI `env:` block).

**To enable full auto-write via the GitHub App** (instead of a PAT):
1. Raise `Secrets` from read to `Read and write` in the App's permissions on GitHub.
2. This forces a re-consent for all installations (users must approve the new scope).
3. Until then, the guided PAT path is the supported route for CI secret auto-write.

### Guided fallback

When auto-write is forbidden or no GitHub token is stored, the backend always
returns `fallback.commands` (one `gh secret set` / `gh variable set` command per
required var, prefixed with `.env.local`-sourced value substitution) and
`fallback.envBlock` (the `env:` YAML snippet to add to the CI workflow). The
console presents these as copyable code blocks so developers are never dead-ended.

### Frontend surfaces

| Surface | Location | What it adds |
|---------|----------|-------------|
| `SdkNativeConnectivityCard` | `apps/admin/src/components/SdkNativeConnectivityCard.tsx` | Fetches `/sdk-diagnostics`, renders status badge, one-click sync CTA, forbidden explanation, guided fallback commands |
| `ConnectPage` section "Native app CI secrets" | `apps/admin/src/pages/ConnectPage.tsx` | Wires the card into the Connect hub beside SDK install |
| `sdkCiSecrets.ts` | `apps/admin/src/lib/sdkCiSecrets.ts` | Pure helpers: diagnostic response types and `sdkCiStatusMeta` |
| `useCiSecretSync` | `apps/admin/src/lib/useCiSecretSync.ts` | React hook for the POST → sync flow (synchronous, no SSE needed) |
| `sdkClientPlatform.ts` | `apps/admin/src/lib/sdkClientPlatform.ts` | `sdkOriginKind` + `sdkPlatformHintFromUserAgent` classify `capacitor://`, `okhttp`, `CFNetwork` signals |

### Build-time guard (glot.it reference implementation)

`scripts/check-mushi-env.mjs` (non-fatal by default, strict with `MUSHI_ENV_STRICT=1`) is
invoked from `prebuild:native` and emits a prominent warning block when
`NEXT_PUBLIC_MUSHI_PROJECT_ID` or `NEXT_PUBLIC_MUSHI_API_KEY` are empty during a
native build. Copy this pattern into any Capacitor/RN project using the Mushi SDK.

---

## Codebase Atlas (`/explore`)

Server-hosted **Codebase Understand** surface in the admin console — parity with [Understand-Anything](https://github.com/Egonex-AI/Understand-Anything) commands.

| Tab group | Routes | Backend |
|-----------|--------|---------|
| Summary | `overview` | `GET /v1/admin/explore/stats` |
| Understand | `ask`, `tour`, `domains`, `knowledge` | `api/routes/codebase-understand.ts` |
| Map | `graph`, `layers` | `GET …/codebase/explore` (+ UA graph JSON when `symbols=1`) |
| Search | `search` | `POST …/codebase/search` (semantic + name modes) |
| Index | `index` | scope settings + analyze job debug |

**Workers & tables (Jun 2026):**

| Object | Role |
|--------|------|
| `codebase-analyze-worker` | Builds UA-shaped graph JSON from `project_codebase_files`; enqueued on push + manual Re-analyze |
| `project_codebase_graph` | Symbol-level graph JSONB per project |
| `codebase_analyze_jobs` | Job queue (service-role only) |
| `project_codebase_wiki_sources` / `…_knowledge_*` | Wiki ingest + RAG merge via `match_knowledge_chunks` |
| `project_settings.codebase_index_scope_paths` | Scoped subdirectory indexing |

**MCP tools:** `ask_codebase`, `get_file_summary`, `get_codebase_tour`, `search_codebase`, `get_codebase_domains`, `analyze_codebase_impact`, `analyze_wiki_knowledge`, `get_repo_digest` (on the default feature set; needs no index).

Graph builder concepts attributed to **Understand-Anything (MIT)** — see `packages/codebase-graph/README.md` and `_shared/codebase-graph-build.ts`.

---

## Production deployment

Maintainers shipping Mushi Cloud or npm SDK releases should follow
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (repo runbook) and the public summary at
[`apps/docs/content/operating/deployment.mdx`](apps/docs/content/operating/deployment.mdx).
Key points: Changesets version PR → merge → **manual `release.yml` dispatch** when
GitHub suppresses the bot merge trigger; Edge Functions / admin / docs deploy on
path-filtered pushes; **DB migrations are manual** (`supabase db push`).

---

## Reporter incentives & page-aware assistant (Jun 18 2026)

Closes three SDK pain points across the four host repos: (1) reporters had no
reason to come back, (2) the reward economy needed console wiring + a turnkey
host receiver, and (3) the console's page-aware chatbot had no in-SDK
equivalent. **All three migrations are applied and verified on remote
(`dxptnwrhwsqckaftyymj`); the `api` edge function is deployed.**

### Automatic point awards (no console config required)

Reporters now earn points on the two moments that matter, awarded server-side
inside the ingest + triage pipeline so incentives work out of the box:

| Moment | Where | Action | Default points |
|--------|-------|--------|----------------|
| Report submitted | `api/helpers.ts` `ingestReport` (after `end_user` link) | `report.submitted` | 10 |
| Report triaged | `classify-report/index.ts` (after classification) | `report.triaged` | 50 |

Both calls go through `awardPointsForEndUser` (`_shared/reputation.ts`), which
enforces `reward_rules` velocity caps, propagates to the tier-evaluator, and
fires the `points_awarded` notification. The dotted actions are seeded in
`LEGACY_POINT_TABLE` so they award with **zero** console config; a project can
override base/cap by adding a `reward_rules` row of the same name.

- **Fire-and-forget**: a rewards failure never blocks ingest or triage.
- **Idempotency**: `report.triaged` is guarded by an explicit prior-award check
  (`end_user_activity.action='report.triaged'` + `metadata->>report_id`) so
  re-classification / stage-2 retries can't double-award.

### One-click reward presets

`POST /v1/admin/rewards/presets/apply` (`jwtAuth` — console only) idempotently installs
recommended default rules (`report.submitted` / `report.triaged` /
`comment_posted`) and a 4-tier ladder (Explorer → Contributor → Champion →
Legend, with `host_credit_payload` grant instructions). Only inserts
actions/slugs that don't already exist, so it's safe to re-run and never
clobbers operator customisations. Surfaced as the "Use recommended defaults"
CTA on the empty-state of `apps/admin/src/pages/RewardsPage.tsx` — ease of
setup before customizability.

### Vault-backed reward webhook secrets + `@mushi-mushi/node` receiver

- `reward_webhooks.vault_secret_id` (migration `20260617235151_reward_webhook_vault_secrets.sql`) stores the raw
  HMAC signing secret in Supabase Vault; `secret_hash` is retained for
  display/equality only. `_shared/reward-webhooks.ts` `loadWebhookSecret` reads
  the raw value back via `vault_get_secret`, falling back to the legacy env var.
  The same migration **restores the canonical `vault_store_secret(text,text,uuid)`**
  function (it was missing on remote, which also broke BYOK key saves).
- `POST /v1/admin/rewards/webhooks` now **mints** a `mushi_whk_…` secret when the
  caller omits one, stores it in Vault, and returns it **once** (API-key style).
- `@mushi-mushi/node` exports `createMushiRewardsHandler({ secret, onTierChanged,
  onPointsAwarded })` — a framework-agnostic receiver (Express middleware +
  Web-standard `fetch` handler) that timing-safely verifies `X-Mushi-Signature`
  and routes events. This is the Mushi → host-repo "grant a role / grant a Stripe
  membership" trigger. See `packages/node/README.md`.

### Cross-app "My Reports" fix

`mushi_get_my_cross_app_reports` (migration `20260617234653_fix_cross_app_reports_columns.sql`) selected
`reports.short_id` / `reports.title`, neither of which exists — every call 500'd.
Now derives `short_id` from the UUID's first 8 hex chars and `title` from
`summary` (falling back to a trimmed `description`). The web widget's My Reports
tab, leaderboard (rank/points), account rank, and rewards "X pts to <next tier>"
display consume this. Since migration `20261202260000` it returns no `app_domain`
(that came from another project's API-key telemetry) and reads only columns that
exist; the widget shows the app's initials instead.

### Page-aware in-SDK assistant

A knowledge-grounded "Ask" tab in the widget. **v1 has zero cross-user data
surface** — it answers only from the page context the SDK publishes and the
operator-authored knowledge corpus, so it structurally cannot leak another
user's data, source, or env.

```
Widget "Ask" tab → apiClient.askAssistant({ message, threadId, context })
  → POST /v1/sdk/assistant (apiKeyAuth, per-project 240/hr cap)
  → verify optional X-Mushi-User-Token (audit only — no user data fetched)
  → BYOK LLM via withAnthropicOrOpenAi (Anthropic primary → OpenAI fallback)
  → structured { kind: 'answer' | 'clarify', … } (generateObject + Zod)
  → log both turns to sdk_assistant_messages (route, model, tokens, cost, latency)
  → return MushiAssistantReply + threadId
```

| Object | Role |
|--------|------|
| `project_settings.assistant_*` | `assistant_enabled`, `assistant_label`, `assistant_greeting`, `assistant_suggestions`, `assistant_knowledge` (corpus, 40k cap) — migration `20260618001234_sdk_assistant.sql` |
| `sdk_assistant_messages` | Per-turn audit log; RLS `RESTRICTIVE` deny-all (service-role/edge-fn only) |
| `POST /v1/sdk/assistant` | `apiKeyAuth` — the assistant turn (security-hardened system prompt, BYOK, structured output, logging) |
| `GET /v1/sdk/config` | Now returns the `assistant` block so the widget shows the tab without a rebuild |
| `GET\|PUT /v1/admin/projects/:id/assistant` | `jwtAuth` — read/update config; the knowledge corpus is **secret-scanned** (rejects keys/tokens/connection strings with `SECRET_DETECTED`) and 40k-capped before persist |
| `GET /v1/admin/projects/:id/assistant/logs` | `jwtAuth` — recent turns for audit/cost review |

**Frontend surfaces:**

| Surface | Location | What it adds |
|---------|----------|-------------|
| `AssistantConfigCard` | `apps/admin/src/components/AssistantConfigCard.tsx` | One-toggle enable + greeting/label/chips; collapsed "Advanced" holds the knowledge editor + recent-turns log |
| SDK configurator | `apps/admin/src/pages/ProjectsPage.tsx` | Mounts `AssistantConfigCard` under `SdkInstallCard` |

**Security model:** the system prompt hard-forbids revealing secrets/source/env
and treats the user's message as untrusted data (prompt-injection resistant);
the knowledge corpus is the only operator-supplied text and is secret-scanned on
write; every turn is logged. Full doc: [`docs/SDK_ASSISTANT.md`](docs/SDK_ASSISTANT.md).

---

## Screenshot preview & consent caption (Jun 19 2026)

Finance and health hosts often disabled screenshot capture because reporters
could not see what would be sent. **v1.19.0** adds a visible preview on the
details step plus a configurable privacy caption — so capture can stay on with
an explicit review-and-remove gate.

```
Reporter opens widget (capture.screenshot on-report/auto)
  → SDK captures screen → data URL
  → Web: <img> preview on step 3  |  RN: thumbnail in bottom sheet
  → Optional caption from widget.screenshotSensitiveHint
  → Reporter Remove / Mark up (web) / Submit
  → POST ingest with or without screenshot blob
```

| Object | Role |
|--------|------|
| `MushiWidgetConfig.screenshotSensitiveHint` | `true` = localized default, `string` = custom, `false` = hide caption |
| `project_settings.sdk_screenshot_sensitive_hint` | Console/runtime store: `NULL` = default, `''` = hidden, string = custom (≤ 200 chars) — migration `20260619102932_sdk_screenshot_sensitive_hint.sql` |
| `GET /v1/sdk/config` | Emits `widget.screenshotSensitiveHint` for runtime merge |
| `PUT /v1/admin/projects/:id/sdk-config` | Persists via `coerceSdkConfigUpdate()` in `api/helpers.ts` |

**Frontend surfaces:**

| Surface | Location | What it adds |
|---------|----------|-------------|
| SdkInstallCard | `apps/admin/src/components/SdkInstallCard.tsx` | Checkbox + optional custom text for screenshot privacy caption |
| ConfigHelp | `sdk-install.screenshot_sensitive_hint` in `configDocs.ts` | Operator docs + link to deep-dive |

**Introduced in:** `@mushi-mushi/core` / `@mushi-mushi/web` **1.19.0** (current: **1.52.1** — see `docs/CHANGELOG.md`).
`@mushi-mushi/react-native` **0.19.0** (current: **0.30.0**). Full doc:
[`docs/SDK_SCREENSHOT_PREVIEW.md`](docs/SDK_SCREENSHOT_PREVIEW.md).

---

## SDK reliability overhaul (Jul 2026)

Fixes CLI browser sign-in desync, host-vs-console config clobbering, and several
backend hardening gaps. User docs:
[runtime config concept](https://kensaur.us/mushi-mushi/docs/concepts/runtime-config),
[CLI loop](https://kensaur.us/mushi-mushi/docs/quickstart/cli-console-loop).
Operator checklist: [`docs/operators/sdk-reliability-overhaul.md`](docs/operators/sdk-reliability-overhaul.md).

### CLI device auth

| Route | Auth | Role |
| --- | --- | --- |
| `POST /v1/cli/auth/device/start` | Public + IP rate limit | Mint device code; accepts `client_id` |
| `POST /v1/cli/auth/device/approve` | JWT | User approves code |
| `POST /v1/cli/auth/device/token` | Public + IP rate limit | CLI polls; sets `cli_token_claimed_at` |
| `GET /v1/cli/auth/device/status` | JWT | Approval page polls until claimed |

Shared logic: `_shared/cli-auth-helpers.ts` (`parseClientId`, `evaluateTokenDelivery`,
60s re-delivery grace). Migration: `20260702015655_cli_auth_two_phase_claim.sql`.

### SDK runtime config

| Object | Role |
| --- | --- |
| `_shared/sdk-config.ts` | Single `normalizeSdkConfig` / `coerceSdkConfigUpdate` (explicit-only emission) |
| `packages/web/src/runtime-merge.ts` | Client merge — host banner/capture win over console defaults |
| `GET /v1/sdk/config` | Runtime payload for SDK |

Full precedence: [`docs/SDK_RUNTIME_CONFIG.md`](docs/SDK_RUNTIME_CONFIG.md).

### Backend hardening (same release)

| Change | Migration / file |
| --- | --- |
| Idempotency cache not readable by project viewers | `20260702034746_request_idempotency_restrict_member_read.sql` |
| Rate limits work for IP-derived actors | `20260702035407_scoped_rate_limits_generalize_actor.sql` |
| MCP JWT validation for write scope | `functions/mcp/index.ts` |
| Canonical hosted tool manifest | `_shared/mcp-hosted-tool-manifest.json` |
| Liveness probe | `GET /health` in `api/routes/discovery.ts` (always-green process up) |
| Readiness probe | `GET /health/ready` in `api/routes/discovery.ts` (DB-aware) |
| Standalone healthz | `GET /functions/v1/healthz` — unauthenticated `{status, db, version}` edge function |
| LLM transient retry before key rotation | `_shared/llm-failover.ts` |

---

## Local workers (Oct 2026)

`mushi work --daemon` (ADR 0048, console ops plan P2; modes P3) replaces the hand-made
lane services: one process per machine, set up with `mushi worker install`
(lanes file `~/.config/mushi/worker.json`, a worker key in the OS keychain or
a 0600 file, a systemd user unit or a Windows scheduled task). Routes in
`api/routes/work.ts` (served by `api-loop`); logic in `_shared/work-lanes.ts`
(closed verb parser, ranking, outcomes) and `_shared/work-claims.ts` (the
lease every dispatcher reads). Migration `20261027150000_local_workers.sql`.

| Route | Auth | Role |
| --- | --- | --- |
| `POST /v1/worker/heartbeat` | `worker:run` key only | Register the machine and its lanes (and `host.takes`, the extra claim kinds the daemon runs: `fresh_eyes`), renew leases; answers only each lane's closed settings (paused, concurrency, model, mode, stop_at, drain, prune_own), the host guards (max_agents, min_free_mem_gb, gh_floor) and `wake` (lane ids whose app has a first-time user test waiting) |
| `POST /v1/worker/claim` | `worker:run` key only | First a first-time user test the console queued for the lane's app, when the daemon takes `fresh_eyes` (ADR 0053 amendment; any claiming lane; returns a run id, start page, goal, visitors, and test accounts only for the operator who queued it on their own machine). Then by the lane's mode. `fix`: the lane's queue first, then classified/reopened reports ranked as `pickReports` does; never a report with an active claim, an in-flight cloud dispatch, a live run, an open PR, or one queued in another lane; returns the report, fix packet and earlier reviews. `skill`: only skill-run rounds in its own queue. `conflicts` (ADR 0049): a merge-queue row of the lane's repository waiting for a conflict agent, under the cap of 2 per PR, by compare-and-set; returns the PR, branch and head. `audit` (ADR 0050): one pass per lane under the hourly cap; returns the models only |
| `POST /v1/worker/claims/:id/renew` / `…/done` | `worker:run` key only | Extend the lease; record the outcome with an infra/code split (infra requeues once a week, then /pipeline `requeue`); a conflict claim's `pushed` needs `headAfter`, and only a claim's own kind of outcome is taken (fix: `pr_opened`/`verdict`; conflict: `pushed`/`refused`; audit: `filed`; fresh_eyes: `ran`, and the run row says why a test failed, stopped or lost its lease) |
| `POST /v1/worker/claims/:id/findings` | `worker:run` key only | An audit claim files one finding its worker reproduced (ADR 0050): screened like a review finding, deduped by file + rule + a hash of the evidence line (`code_audit_keys`), ≤12 an hour per app under `FILED_REPORTS_PER_HOUR`, `source = 'code_audit'`; a new finding is a signal (ADR 0075 §7) and no fix lane takes it until a person promotes it |
| `POST /v1/worker/revoke` | `worker:run` key only | The key revokes itself |
| `GET /v1/admin/work/lanes` | `adminOrApiKey(mcp:read)` | Hosts, lanes, queues, recent runs, and `flags` worst first (`mushi worker status`, MCP `get_worker_status`, the /pipeline Workers tab) |
| `GET /v1/admin/work/stats` | `adminOrApiKey(mcp:read)` | Flag count, danger count and the worst title: the Pipeline sidebar badge (nav-meta slice `workers`) |
| `POST /v1/admin/work/claims/:id/stop` | `jwtAuth`, the app's owner/admin or the machine's owner | "Stop this run": ends the claim as `stopped` (audited); the next heartbeat lists it as lost and the machine stops the agent and pushes nothing more |
| `POST /v1/admin/work/hosts/:id/recheck` | `jwtAuth`, the machine's owner | "Re-check the account": the heartbeat answers `recheckAccount: true` until the machine ran `cursor-agent status` again |
| `POST /v1/admin/work/hosts/:id/cursor-account`, `GET …/cursor-login` | `jwtAuth` console session, the machine's owner (API keys 403 `CONSOLE_ONLY`) | "Switch account" (ADR 0048 amendment 2026-10-28 b): names the Cursor account the lanes may spend (`work_hosts.cursor_account`, sent as `cursorAccount` in the heartbeat answer, overriding worker.json) and asks for a sign-in (`cursorLogin: { requestId }`); the daemon finishes its runs, runs `cursor-agent logout` + `login` with `NO_OPEN_BROWSER=1` and reports the approve link, which only the GET returns, only to the owner; it ends signed_in, wrong_account, failed or expired. 409 `CLI_TOO_OLD` without `host.can: ["cursor_login"]`, `IN_PROGRESS` unless `restart: true`. Migration `20261028150000_worker_cursor_account.sql` |
| `PATCH /v1/admin/work/lanes/:id`, `PUT …/queue` | `jwtAuth`, non-viewers | Lane settings; the queue (replace or append). Takes (`min_severity`) is `critical`, `high`, `medium`, `queue_only` (only queued reports, never a ranked one; migration `20261204430000`), `captures_only` (captures and first-time user tests, never code work, no queue; migration `20261204720000`, also refused by the `work_claims` insert trigger) or null |
| `POST /v1/admin/work/lanes/:id/queue/move-all` | `jwtAuth`, non-viewers of both lanes' app | `{ toLaneId }`: every waiting report to the end of another lane of the same app (never a captures-only lane or a revoked machine's); each moved row keeps `moved_from_lane` + `moved_reason` (migration `20261204720000`); one audit row |
| `PATCH` / `DELETE /v1/admin/work/hosts/:id` | `jwtAuth`, the host's owner | Host guards; revoke the host and its key |
| `POST /v1/admin/work/hosts/:id/lanes` | `jwtAuth`, non-viewers of each lane's app | `{ paused }`: "Pause all lanes" / "Resume all N paused lanes" on one machine (2026-12-04). One audit row per changed lane, written first; a revoked machine refuses (409 `HOST_REVOKED`); resuming skips a lane whose stop date passed; the answer lists `changed`, `unchanged`, `skipped` (with `reason`) and `draining` |
| `POST /v1/admin/work/key` | `adminOrApiKey(mcp:write)` | Mint a `worker:run` account key for apps the caller reaches as a non-viewer |

| Object | Role |
| --- | --- |
| `work_hosts` / `work_lanes` / `work_queue` / `work_claims` | Machines (sha256 host id, as `ci_runner_hosts`; `takes`, migration `20261028090000_fresh_eyes_queue.sql`), lanes (one app on one machine; clones stay local; `mode` fix, followups, conflicts, audit or skill; `repo` owner/name of the clone; `review_model` an audit's veto model), queues, and the 45-minute lease (`kind` fix: one active claim per report; conflict: one per `merge_queue_id`; audit: no target; fresh_eyes: one per queued `ux_run_id`). RLS service role only. Migrations `20261027150000_local_workers.sql`, `20261027180000_worker_modes.sql` |
| `code_audit_keys` | Code-read audit findings already filed (ADR 0050): one row per app and file + rule + evidence hash; the unique key makes filing race-proof. Service role only |
| `worker:run` scope | Reaches `/v1/worker/*`, the local follow-up routes, report filing (`queue.laneId`, own lanes only), `POST/PATCH /v1/admin/fixes` + `POST /v1/admin/fixes/:id/review` only on its own active claim (`workerClaimDenial`), and the fresh-eyes PUT, uploads and findings only for the test its machine claimed. Never merge, settings, keys or minting test accounts; mcp:write does not imply it |
| Lease checks | `dispatchFixForReport`, `POST /v1/admin/fixes/dispatch`, spend-down's candidates, `fix-worker` before an agent starts, `skill-runs` (waits). A claim counts while `status = 'active' AND lease_until > now()`; a failed read skips the report; a missing table (42P01 / PGRST205) means no claims |
| Worker flags (ADR 0048 amendment 2026-10-28) | The heartbeat carries each run's stage (`prepare`/`agent`/`commit`/`push`/`pr`), ages in seconds, model and last 4 log lines (lane `status.inflight`), and per host the Cursor account check and `gh` sign-in as they answered (`status.checks`), who holds each agent space (`status.slots`), load, cores and why it waits; cleaned on the machine (`packages/cli/src/worker/telemetry.ts`) and again on the server (`_shared/work-telemetry.ts`: no keys, tokens, paths or source lines, e-mails masked). `_shared/work-flags.ts` derives `host_offline`, `machine_not_ready`, `run_stuck` (>45 min, with stage), `lanes_waiting` (>15 min, naming the holders), `account_check`, `gh_signed_out`, `machine_waiting`, `machine_busy`, `hook_failures`, `unmanaged_run` (a `fix_attempts.agent = 'mcp'` run with no claim) and `credits_idle`; routes in `api/routes/work-status.ts`. Console: the Workers tab (`WorkerFlags`), a strip above the Pipeline tabs, the Pipeline sidebar badge, Home Needs you, Spend credits. Migration `20261028120000_worker_recheck.sql` (`work_hosts.recheck_requested_at`) |

## Repo clean-up (Oct 2026)

Repo → Clean up (ADR 0051, console ops plan P4) does from the console what the
owner did by hand on 2026-10-27: delete merged or closed PR branches, close
superseded agent PRs, turn on GitHub's automatic branch deletion. Only what
Mushi recorded (fix attempts, release trains, UX runs, SDK upgrades, CI cost
fixes), never a branch picked by name. Routes in `api/routes/repo-housekeeping.ts`
(served by `api-loop`); rules in `_shared/repo-housekeeping.ts`; reads in
`_shared/repo-housekeeping-load.ts`; the executor in
`_shared/repo-housekeeping-run.ts` (injected into `executeConnectorAction` only
by api-ext; the org connector-action routes in `api` answer `USE_REPO_CLEANUP`
and leave the approval unclaimed). Migration `20261027183000_repo_housekeeping_items.sql`.

| Route | Auth | Role |
| --- | --- | --- |
| `GET /v1/admin/projects/:id/repo-cleanup` | `adminOrApiKey(mcp:read)` | Per bound repo: branch candidates (recorded PR merged/closed, tip = that PR's last commit), fix-PR candidates (superseded, Opus hold at the head, no new commit for `staleDays` 7–90, default 14), kept items with the reason, the `delete_branch_on_merge` setting, recent clean-ups with per-item results, restorable branches, the race note. Stops under 300 GitHub calls left |
| `POST /v1/admin/projects/:id/repo-cleanup/requests` | `adminOrApiKey(mcp:write)`, non-viewers, 5 an hour per app | `{ action: delete_branches \| close_prs \| set_delete_branch_on_merge, repo, keys?, staleDays?, reason? }`: rebuilds the preview and stores exactly the chosen candidates (≤ 50) as a legacy-backed GitHub `connector_actions` row. Nothing changes on GitHub |
| `POST /v1/admin/projects/:id/repo-cleanup/restore` | `adminOrApiKey(mcp:write)`, non-viewers | `{ itemIds }`: a `restore_branches` request for branches Mushi deleted, at the commit it kept |
| `POST …/repo-cleanup/requests/:actionId/approve\|reject\|execute` | console JWT, owner/admin | The shared connector-action approve (hash-matched, 1 h) and execute (single use). Execute refuses before the claim when the app ran 5 clean-ups in the last hour; answers 202 while a long run goes on |

At run time every item is checked again on fresh GitHub reads: the default
branch, a protected branch, the head or base of an open PR, a running Mushi
row (an unfinished fix attempt, a queued or running cloud review follow-up, a
merge-queue conflict agent, a running train, UX run, SDK upgrade or CI cost
fix) and a moved tip are refused; a PR whose head moved, that merged or closed,
or that rides a release train is refused. The branch and its commit are
written to `repo_housekeeping_items` before the delete (no row, no delete); the
delete is GraphQL `updateRefs` with `beforeOid`, else re-read then REST
`DELETE` (`method = 'reread'`). `close_prs` runs `_shared/fix-close.ts`, the
same close as /pipeline (team note on the report). One `org_audit_events` row
per item (`repo_cleanup.<action>.<outcome>`, the person who ran it). Token: the
project's (else organization's) stored GitHub token only; Contents and Pull
requests write, Administration write for the setting. CLI: `mushi repo cleanup
show|request|restore`.

## Per-app Home (Oct 2026)

Console Home → Today (`apps/admin/src/pages/DashboardPage.tsx`, sections in
`apps/admin/src/components/home/*`) reads one call, served by `api-ext`
(`api/routes/project-home.ts`; decisions in `_shared/project-home.ts`):

| Route | Auth | Role |
| --- | --- | --- |
| `GET /v1/admin/projects/:id/home` | `jwtAuth` (members) | App card, four health lights (site up from `site_watches` / `site_watch_pages` / `synthetic_runs`; errors today from reports (the report list's UTC calendar days, so the count matches `/reports?days=1`); SDK sending from SDK key heartbeats; CI on main from `ci_jobs`, infra stops amber per ADR 0033), Needs you (≤5, pipeline groups reused from `readPipeline`), release stations + tickets waiting by severity, page map (`session_page_views`, report URLs, broken pages), week vs last week, access (repo, members, SDK freshness, key labels and last use only), grouped activity. Each section reads with its own deadline and reports `ok` / `not_connected` (with a connect hint) / `error`; counts are exact |
| `POST /v1/admin/projects/:id/home/thumbnail` | `jwtAuth` (non-viewers) | Screenshot of the live site (Firecrawl `/v2/scrape` `screenshot`) on the project's own Firecrawl key only (409 `FIRECRAWL_KEY_REQUIRED` on the platform key); one per app per 10 min (429) |

| Object | Role |
| --- | --- |
| `project_home_thumbnails` | One row per app: `storage_path`, `page_url`, `captured_at`, `last_attempt_at` (conditional-update capture claim), `last_error`. Members read, service role writes. Migration `20261027120000_project_home_thumbnails.sql` |
| `app-thumbnails` bucket | Private, png / jpeg / webp ≤5 MB, one object per app (`<project_id>/home.<ext>`), read through 1-hour signed URLs. Firecrawl's hosted URL is never stored (`_shared/home-thumbnail.ts`) |

Opening Home captures a new screenshot in the background only while the
app's live-site watch is on, with its own Firecrawl key, and the last
capture is over 7 days old (at most one try a day).

## Health check (Oct 2026)

One registry of every setup and health check (plan-simplicity-2026-10 Phase 1,
ADR 0054, Proposed). `_shared/health-checks.ts` adapts setup gaps, SDK health,
the SDK diagnostics launcher verdict and the server doctor into one shape:
id, status (`ok` / `problem` / `unknown`; a check that cannot be read is never
`problem`), plain-English detail, fix (`auto`, `one_click`, `guided`), the
automations it `blocks` and its part. Route in `api/routes/health-checks.ts`
(served by `api-ext`).

| Route | Auth | Role |
| --- | --- | --- |
| `GET /v1/admin/health-checks` | `adminOrApiKey(mcp:read)`, members; a project key only its own app | `?projectId=` one app, else every app the caller opens (≤10); `refresh=1` re-checks setup gaps; `audience=platform` adds the doctor's platform lines. Per app: `checks` (problems first), `fixFirst` (≤3 root causes with `affects`, the items of /pipeline groups each explains), `counts`, `gate.today` (shadow counts); top level `gate.mode`. Read by `mushi doctor` (warnings only) and MCP `diagnose_setup`; Home's "Fix these first" uses the same registry from the stored setup gaps only (`homeHealthChecks`, never a live probe) |

| Object | Role |
| --- | --- |
| `_shared/health-gate.ts` | Stop the line: `fix-worker` (automatic dispatches), `review-followup`, `merge-queue` (train tick, a PR's turn, a conflict agent) and `spend-down-worker` ask it before starting work for an app. Switch `mushi_runtime_config.health_gate_mode`: `off` (default; missing row, failed read or any other value), `observe` (records, runs as before), `enforce` (withholds; the work stays where it was and resumes on its own). Reads the stored `setup_gap_results` (over an hour old = `unknown`) and the follow-up key live; `unknown` never pauses. Only withholds: never around `gatedMergePullRequest` / `gatedTrainMerge`, the Opus hold, verified merge or draft → ready |
| `health_gate_shadow` | Per app, automation, check, UTC day and mode: how often the gate would pause (observe) or paused (enforce); `health_gate_record()` RPC. Service role only. Migration `20261029150000_health_gate_shadow.sql` |
| `pipeline-view.ts` `tagRootCauses` | A stuck /pipeline group gets `rootCause: { checkId, count }` when that check is a problem for every item's app; Home then shows the cause once instead of the group |

## Journey optimizer (Nov 2026)

In the console it is **Where people get stuck** (`/journeys`). Pillar 2 of [ADR 0058](./docs/adr/0058-one-stop-platform-to-enhance-vibe-coded-apps.md):
how people move through the app, and what in the site map gets in their way.
Console page `/journeys` (`apps/admin/src/pages/JourneysPage.tsx`). Routes in
`api/routes/journeys.ts`, served by `api-ext` (by `api-loop` from 2026-12-01 to 2026-12-24; `api` forwards these paths).

| Route | Auth | Role |
| --- | --- | --- |
| `GET /v1/admin/projects/:id/journeys?days=7|30|90` | `adminOrApiKey(mcp:read)` (members) | The map: page-to-page moves from real visits (`session_page_views`), the newest finished scan's links, and findings, each with a plain-English suggestion and a copy-ready prompt for the coding agent. No key needed |
| `POST /v1/admin/projects/:id/journeys/scan` | `adminOrApiKey(mcp:write)` (non-viewers) | `{ base_url? }`. Starts a site scan: Firecrawl maps the live site and starts a batch scrape of up to 40 pages, no LLM. Firecrawl runs the batch on its side; each GET of the journeys route checks it (`advanceScan`) and saves the pages once it is done, so no edge isolate waits on slow pages. One scan at a time per app, at most one every 10 minutes. Needs a Firecrawl key (`FIRECRAWL_NOT_CONFIGURED` otherwise) |
| `PUT /v1/admin/projects/:id/journeys/recording` | `adminOrApiKey(mcp:write)` (non-viewers) | `{ hours: 0–168, sample_rate?: (0,1] }`. Opens, extends or stops (hours 0) the on-demand visit recording window for apps whose SDK runs `trackSessions: 'on-demand'`. Returns `{ recording: { until, sampleRate } }`; GET returns the same block |

| Object | Role |
| --- | --- |
| `_shared/journey-map.ts` | Pure. Builds transitions from `session_page_views` and the findings: `broken`, `dead_end`, `high_exit`, `loop`, `reload`, `duplicate_page` (content fingerprint), `route_variant`, `duplicate_title`, `orphan`, `deep_page`, `unvisited`; `agentPrompt()` writes the prompt for each |
| `site_structure_scans` | One row per scan: status, base URL, the Firecrawl `batch_id`, and per page its title, internal links and a content fingerprint |

Also from the editor: MCP `get_journeys` (`mcp:read`), `scan_site_journeys` and `record_journeys` (`mcp:write`); CLI `mushi journeys`, `mushi journeys scan` and `mushi journeys record`.

---

## HTTP API surfaces — operator reference

Generated manifest: [`docs/API_ROUTE_MANIFEST.generated.md`](docs/API_ROUTE_MANIFEST.generated.md) (`pnpm gen:route-manifest`). OpenAPI subset: `GET /functions/v1/api/openapi.json`.

### SDK ingest (`apiKeyAuth`)

| Route | Role |
| --- | --- |
| `POST /v1/reports` | Single report ingest |
| `POST /v1/reports/batch` | Batch ingest |
| `POST /v1/ingest/spans` | OTel span ingest |
| `POST /v1/ingest/metrics` | Code-health + bundle metrics |
| `POST /v1/sdk/activity` | Reporter activity events |
| `POST /v1/sdk/discovery` | SDK observation inventory |
| `POST /v1/sdk/assistant` | In-widget Ask tab |
| `GET /v1/sdk/config` | Runtime SDK config pull |
| `GET /v1/reports/:id/status` | Report status poll |
| `/v1/sdk/me/*` | Cross-app reporter rewards surface (`rewards.ts`) |

Every `apiKeyAuth` request (except `/ingest-setup` and `/ingest/runner`) also
writes a heartbeat in the background (`_shared/auth.ts`): `project_api_keys.last_seen_*`
(latest only, 30 s throttle), and `project_api_key_origins` through
`record_api_key_origin()` (one row per key and origin kind: `localhost`,
`live_web`, `native`, `server`, `unknown`, from `_shared/sdk-origin.ts`; first
and last seen; a scheme + host sample only; 5-minute throttle, 2 s timeout,
failures logged, never on the request path; migration
`20261029120000_project_api_key_origins.sql`). A project's first check-in of a
kind emits `sdk_seen_localhost` or `sdk_seen_live`.

**New-user path events** (plan-simplicity Phase 0, `_shared/funnel-steps.ts`):
server product events written once per project into the company funnel, each
with an actor (the person, else the project owner), never onto an app that
already had the step (for `sdk_seen_*` best effort: before this, each key kept
only its latest origin, which the migration backfilled): `sdk_seen_localhost`, `sdk_seen_live` (heartbeat),
`first_real_report` (ingest; a deployed app's end-user report, `activation.ts`
rules; `first_report_received` is unchanged and also counts a localhost test
bug), `first_diagnosis_viewed` (the setup-funnel diagnosis route),
`first_fix_dispatched` (`_shared/dispatch.ts` and `POST /v1/admin/fixes/dispatch`;
not fix-worker's own insert), `first_fix_merged` (`finalizeFixMerge`).
`company_funnel_weekly` reports them per week for outside projects only
(no operators, synthetic accounts or complimentary organizations).

### Host-backend erasure (erase token, no API key)

| Route | Role |
| --- | --- |
| `POST /v1/sdk/erase-subject` | Account deletion: deletes one end user's reports (screenshots first) and reporter data in the project; org identity too with `erase_identity`. `X-Mushi-Erase-Token` = HS256 with the project identity secret, `purpose: "erase-subject"`, ≤5 min. ADR 0022, `erase-subject.ts`. |

### MCP / CLI sync mirror (`adminOrApiKey` or scoped JWT)

Prefix **`/v1/sync/*`** — reports, lessons, ingest-setup mirrors for MCP and CLI offline sync. See `api/routes/sync.ts`.

### Skills HTTP routes (`requireAuthOrApiKey`)

Under **`/v1/admin/skills/*`**: catalog (`GET /`, `GET /:slug`), sources CRUD + `POST /sources/:id/sync`, pipeline runs + checkin, `GET /cloud-readiness`. See `api/routes/skills.ts`.

---

## Voice loop, cloud agents, MCP 2026-07-28 (Sep 12 2026)

Plan 017 (`docs/execplans/dead-code-voice-agent-loop.md`, ADRs 0007–0013).

- **Hosted MCP is dual-era**: legacy clients (2024-11-05 … 2025-11-25) keep `initialize`; 2026-07-28 clients use `server/discover`, per-request `_meta`, `Mcp-Method`/`Mcp-Name` headers, MRTR `input_required`, and the `io.modelcontextprotocol/tasks` extension (`tasks/get|update|cancel` over `fix_dispatch_jobs`). Modules: `_shared/mcp-protocol.ts`, `mcp-mrtr.ts`, `mcp-tasks.ts`.
- **Voice intake**: `api/routes/intake-voice.ts` (`POST /v1/intake/voice`, scope `voice:write`), `_shared/voice-intake.ts` / `voice-intent.ts` / `stt.ts` / `voice-return.ts`; inboxes: iOS Shortcut (text), Slack (`api/routes/slack-events.ts`: Events API + `/mushi` commands), Telegram (`telegram-webhook` function + `api/routes/telegram-admin.ts`), installed console PWA (`apps/admin` share_target + tap-to-talk). Tables: `voice_intake_sessions`, `telegram_chat_bindings`, `telegram_bind_codes`, `user_push_subscriptions`; bucket `voice-intake`; `reports.source`.
- **Cloud agents**: `_shared/agent-adapters.ts` (`cursor_cloud` via `_shared/cursor-cloud.ts` v1 API, `github_cloud_agent` via `_shared/github-agent-tasks.ts`, `anthropic_managed` stub); `fix-worker` dispatches and writes `fix_attempts` up front; completion via `cursor-webhook` (v0 callback) or `agent-status-poll` (cron `5-55/5`); unknown agents are a 400 at `POST /v1/admin/fixes/dispatch`.
- **A2A 1.0 wire format** (`taskPushNotificationConfig`, StreamResponse callbacks, `/.well-known/agent-card.json`) with 0.3 aliases.
- **Web Push**: `_shared/web-push.ts` (`@pushforge/builder`, host allowlist), `api/routes/push.ts`; secrets `VAPID_*`.
- **Dead-code gate**: knip@6 baselines in `docs/execplans/knip-baseline/`, ratchets in the `build` job (`check:residue`; `check:env-source-parity` fails the build when a source read is missing from every `.env.example`).

## Fresh-eyes runs (Oct 27 2026)

ADR 0053 (amended 2026-10-28). In the console it is the **First visit test**. `mushi ux fresh-eyes --url <landing> --goal "<text>"` (`packages/ux/src/fresh-eyes.ts`, `fresh-eyes-terminal.ts`, `fresh-eyes-report.ts`, `fresh-eyes-request.ts`): a model that has never seen the product tries one goal, signed out; code times app wait plus reading (never model think time) to a code-defined goal check and files measured stalls after a model-free replay, opinions only when 2 sessions agree.

| Object | Role |
| --- | --- |
| Guard `writes: 'same-origin'` | `guard.ts`: writes only to the app's origins; payments, third-party sign-in and the public `auth/v1` sign-up, OTP and recovery calls refused in every mode |
| `POST /v1/admin/fresh-eyes/test-account` | api-ext, operator only (`MUSHI_OPERATOR_USER_IDS`, account-level key or session): confirmed synthetic Mushi account, password returned once (`_shared/synthetic-accounts.ts`, shared with the worker claim) |
| `POST /v1/admin/projects/:pid/fresh-eyes` | Run now (non-viewers): `{ url, goal, sessions?, successText?, dryRun?, withAccount? }` queues `ux_runs` status `queued` only when a computer can take it (409 `NO_WORKER` in plain words otherwise), ≤2 open and 6 an hour per app; `withAccount` only for an operator's console session on Mushi (a 2-hour single-use grant, no password stored). `…/:runId/cancel` stops a test no computer took yet. The GET adds `defaults` (start page from the app's last test, site watch, site audit or crawler address; Mushi's landing only for Mushi), `canUseTestAccount` and `runner` (ready, busy, paused, outdated, offline, none), and stops queued tests older than a day |
| `synthetic_accounts` | service role only; also listed in `operator_users`; `emitProductEvent` skips them (`is_synthetic_subject`); `retention-sweep` deletes them after 24 h |
| `ux_runs.kind = 'fresh_eyes'` | timeline, `ttfv_seconds`, steps, `stalled_at`; `PUT/GET /v1/admin/projects/:pid/fresh-eyes[/:runId]`, `…/uploads`, `…/findings` (`reports.source = 'fresh_eyes'`) |
| `metric_series` | `fresh_eyes.ttfv_seconds`, `fresh_eyes.steps`, one row each per finished run |
| Console | **First visit test** page (`/first-user-test`; ⌘K finds it as fresh eyes, onboarding test, new user test; `/ux-runs?tab=fresh-eyes` redirects there): Run now, live status on `ux_runs`, timeline; Home "First-time setup" light once a run exists |
| Run now on a local worker (amendment 2026-10-28) | Claim kind `fresh_eyes` (`api/routes/work-fresh-eyes.ts`, rules in `_shared/fresh-eyes-queue.ts`): any claiming lane of the app whose daemon sends `takes: ['fresh_eyes']` takes it first; the daemon runs `mushi-ux fresh-eyes --request-stdin --sync [--file \| --dry-run]` with Node, no shell, the run on stdin (`packages/cli/src/worker/fresh-eyes.ts`); test accounts minted at claim time only on the granting operator's own machine, sent once in the claim answer (`no-store`), never stored or logged |

Operator guide: [`docs/operators/fresh-eyes.md`](docs/operators/fresh-eyes.md). A charter-driven `ux` lane mode for other UX runs is still BL-138.

## Ops hub (Nov 17 2026)

Plan: [`docs/execplans/ops-hub-slack.md`](docs/execplans/ops-hub-slack.md). User docs: `apps/docs/content/integrations/ops-hub.mdx`. Migration `20261117120000_ops_hub.sql` (apply before deploying `api`, `api-ext`, `webhooks-github-indexer`, `site-watch-poll`, `sentry-seer-poll`).

| Object | Role |
| --- | --- |
| `POST /v1/ops/events` | An app server's payment / release / alert. Key scope `ops:write` only (refused from a browser, implied by nothing), 422 `PII_REJECTED`, dedupe, 120/min per app (fails closed). Served by `api-ext`; `api` forwards. |
| `POST /v1/ops/slack/commands`, `/v1/ops/slack/interactions` | The team's own Slack bot: slash command (`status`, `sales`, `releases`, `alerts`, `bugs`, `ci`, `apps`, `mute`, `unmute`, `help`) and the Acknowledge / Mute 24h buttons. Verified with the org's signing secret, found by `team_id`. |
| `/v1/admin/ops/*`, `POST /v1/admin/projects/:id/ops-key` | Console (`jwtAuth`): feed, ack, coverage, Slack settings (secrets in Vault, never returned), the ops key. |
| `_shared/ops-format.ts` / `ops-events.ts` / `ops-slack.ts` / `ops-commands.ts` | Pure payload + PII guard + threads; record + deliver (`chat.postMessage`, `chat.update`, `reactions.add`, webhook fallback, mutes); command answers. |
| `_shared/ops-sources.ts` | Mushi Mushi's own sources for orgs with the bot on: GitHub production `deployment_status`, Sentry new errors / regressions / resolves, edge canary down / up. |
| `ops_events`, `ops_slack_settings`, `ops_mutes`, `ops_coverage(uuid)` | RLS on all: members read events and mutes; settings and the function are service role only. |
| Console `/ops` | `OpsPage` + `components/ops/*`; Settings → General → Team Slack bot (`SlackBotCard`); Manage apps → the app → Ops key (`OpsKeyRow`). |

## Live until confirmed, promise health, encryption (Dec 9 2026)

ADRs 0136–0139. User docs: `apps/docs/content/admin/reports.mdx` (Live and Confirmed, Fix first, close dialog), `quickstart/live-to-confirmed.mdx`, `admin/judge.mdx` (Promise health), `admin/screens.mdx` (explore, coverage map), `admin/security.mdx` (Encryption).

| Object | Role |
| --- | --- |
| `GET /v1/admin/reports/:id` `live_confirmation`, `repair` | The four E4 routes (person, check, acceptance, signal; `_shared/assessment.ts` `liveConfirmation`) and the repair axes from view `report_repair`. The console says Live below E4 and Confirmed at it, never "Fixed" (`apps/admin/src/lib/doneWords.ts`, guarded by `doneWords.test.ts`). |
| `PATCH /v1/admin/reports/:id` `closed_reason` | Adds `accepted_risk` (security findings only, with `accepted_until`; nothing reopens it by itself). The bug page's close dialog also offers `not_reproducible` as "Happened once, not reproducible". |
| `GET /v1/admin/projects/:id/promise-health` | Judge page's Promise health, N1–N7 metrics from `docs/experience/promise-map.md`. Served by `api-loop`. |
| `GET /v1/admin/projects/:id/experience/heat` | Home's "Where flow breaks" and the breakdown coverage line. Served by `api-loop`. Breakdowns need release flag `ebt_v1` (owner only, ring 0). |
| `GET /v1/admin/projects/:id/pq-readiness`, `POST …/run` | Is it safe to ship? › Encryption, post-quantum readiness by layer (ADR 0136, flag `pq_readiness`, owner only). Served by `api-more`. |
| `POST /v1/ux/captures/:runId/coverage`, `GET /v1/admin/projects/:pid/ux-captures/coverage` | The Screen scores explore run's coverage map (ADR 0137, flag `screens_explore`, owner only); the worker claim is `screens_explore`. Served by `api-loop`. |
| `byok_keys.base_url` for `firecrawl` | A self-hosted Firecrawl address, checked on save and every call (`_shared/web-fetch-provider.ts`); it cannot take screenshots, run page actions or monitors. |
| `safety_evaluate` | The regressions stop counts one merge once (`merge_sha`), migration `20261216100000_safety_stop_counts_merges.sql`. |
| `agent-pr-review` | Re-reviews read only the new commits, an unchanged head is never reviewed twice, at most 3 automatic rounds per PR (ADR 0030 amendment, migration `20261215171500_fix_review_rounds.sql`). |

## ExecPlans

Detailed, phase-by-phase implementation plans live in
[`docs/execplans/PLANS.md`](docs/execplans/PLANS.md).

Each plan follows the OpenAI ExecPlans format: a self-contained, numbered
checklist that a coding AI can execute step by step without additional
context.
