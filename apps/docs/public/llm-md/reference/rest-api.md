# REST API reference

Source: https://kensaur.us/mushi-mushi/docs/reference/rest-api

---
title: REST API reference
description: Every REST route an API key can call, generated from the server code, with the stable OpenAPI contract and what each other route is.
---

# REST API reference

  Generated from the route code by `scripts/gen-rest-reference.mjs`. Do not edit by hand: run `pnpm gen:rest-reference`.

The API lives at `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api`. It has two layers:

- **The contract** (OpenAPI 2.3.0): 114 operations that are stable. Changes to them are additive; removing or renaming one needs a new major version. Download [openapi.json](https://kensaur.us/mushi-mushi/docs/openapi.json), or read it from the API itself at `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/openapi.json`.
- **The reference**: every other route an API key or nobody can call (394 routes). They work, but they are shaped for the console, the CLI or the MCP server and may change between releases. The machine-readable list is [api-routes.json](https://kensaur.us/mushi-mushi/docs/api-routes.json).

Routes that only the console's signed-in session can call are not listed here. Send an API key in the `X-Mushi-Api-Key` header; [Project ID and API keys](/concepts/credentials) explains the scopes.

| Status | Routes | Meaning |
| --- | ---: | --- |
| `contract` | 104 | In the OpenAPI contract (listed below). Stable. The other 10 contract operations need a console session. |
| `contract-debt` | 233 | Works with an API key, but is not a stable contract yet: it can change between releases. Routes move into the contract over time; the gate fails if this count grows past its recorded maximum. |
| `console-only` | 77 | Only the Mushi Mushi console calls it. It is shaped for one screen and changes with it, so it is no promise to anyone else. |
| `repo-script` | 2 | Only a script in this repository calls it, for our own upkeep. |
| `no-known-caller` | 11 | Nothing in this repository calls it, and none of these 11 routes was called in the 7 days of logs to 2026-12-23. That does not prove it is unused, so it stays, but it is not promised to anyone (BL-293). |
| `no-api-key` | 45 | Called without a project API key: discovery and health, public pages, sign-in and OAuth steps, signed links, and routes that check their own credential inside the handler. |
| `webhook-receiver` | 8 | Called by another service (GitHub, Sentry, Slack and others), which proves itself with a signature or an OAuth exchange. |
| `worker` | 18 | Called by a Mushi Mushi worker daemon with its worker:run key. |

## The contract

| Method | Path | Summary | Scopes |
| --- | --- | --- | --- |
| POST | `/v1/a2a/tasks` | A2A v1.0.0 — create a Task | mcp:write, console session |
| GET | `/v1/a2a/tasks/{id}` | A2A v1.0.0 — get Task state | mcp:read, console session |
| POST | `/v1/a2a/tasks/{id}:cancel` | A2A v1.0.0 — cancel Task | mcp:write, console session |
| GET | `/v1/a2a/tasks/{id}:subscribe` | A2A v1.0.0 — subscribe to Task events (SSE) | mcp:read, console session |
| POST | `/v1/admin/auth/token` | RFC 6749 token endpoint (refresh + introspection) | console session |
| GET | `/v1/admin/fixes/{id}/verification` | Is this fix proven on its current head commit | mcp:read, console session |
| POST | `/v1/admin/fixes/dispatch` | Dispatch a fix attempt | fixes:dispatch, console session |
| GET | `/v1/admin/fixes/dispatch/{id}` | Get fix dispatch state | mcp:read, console session |
| GET | `/v1/admin/fixes/dispatch/{id}/stream` | Subscribe to AG-UI v0.4 fix dispatch events | mcp:read, console session |
| POST | `/v1/admin/fixes/dispatches/{id}/cancel` | Cancel a fix dispatch | console session |
| GET | `/v1/admin/inventory/{projectId}` | Current inventory.yaml snapshot | mcp:read, console session |
| GET | `/v1/admin/inventory/{projectId}/findings` | Latest gate findings (5-gate composite) | mcp:read, console session |
| GET | `/v1/admin/orgs/{orgId}/break-even` | How many paying customers each app needs | mcp:read, console session |
| POST | `/v1/admin/pdca/improve-qa-stories` | Rewrite the tests that failed | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/ai-probes` | Endpoint probes: target, proof and last run | mcp:read, console session |
| POST | `/v1/admin/projects/{id}/ai-probes/run` | Run the endpoint probes | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/ai-scan` | AI and agents scan: findings and last run | mcp:read, console session |
| POST | `/v1/admin/projects/{id}/ai-scan/scan` | Scan the connected repo for AI and agent risks | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/ai-scan/tokens` | Where the app’s model tokens went, per stage | mcp:read, console session |
| GET | `/v1/admin/projects/{id}/fix-agent` | Who writes this app’s fixes | mcp:read, console session |
| PUT | `/v1/admin/projects/{id}/fix-agent` | Choose who writes this app’s fixes | mcp:write, console session |
| POST | `/v1/admin/projects/{id}/ops-key` | Mint an ops:write-only key for an app server (plaintext returned once) | console session |
| POST | `/v1/admin/projects/{id}/runner-key` | Mint a runner:write-only key for a CI runner host (plaintext returned once) | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/security-check` | Supabase security check: findings and last run | mcp:read, console session |
| POST | `/v1/admin/projects/{id}/security-check/scan` | Start a security check now | mcp:write, console session |
| POST | `/v1/admin/projects/{id}/security-check/verify` | Re-test one security finding | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/sentry/policy` | What Mushi Mushi does with this app’s Sentry issues | mcp:read, console session |
| PUT | `/v1/admin/projects/{id}/sentry/policy` | Change the Sentry policy | mcp:write, console session |
| GET | `/v1/admin/projects/{id}/videos` | The app’s finished videos | mcp:read, videos:write, console session |
| POST | `/v1/admin/projects/{id}/videos` | Reserve a video and get its upload URL | mcp:write, videos:write, console session |
| DELETE | `/v1/admin/projects/{id}/videos/{vid}` | Delete a video and its file | mcp:write, videos:write, console session |
| POST | `/v1/admin/projects/{id}/videos/{vid}/finalize` | Finish an upload | mcp:write, videos:write, console session |
| GET | `/v1/admin/projects/{id}/videos/voices` | The voices to compare for one video | mcp:read, videos:write, console session |
| PUT | `/v1/admin/projects/{id}/videos/voices` | Send the voices to compare for one video | mcp:write, videos:write, console session |
| POST | `/v1/admin/projects/{id}/videos/voices/pick` | Pick a voice for a video | mcp:write, videos:write, console session |
| GET | `/v1/admin/projects/{id}/videos/voices/picks` | The voice picked for each video | mcp:read, videos:write, console session |
| POST | `/v1/admin/projects/{pid}/timeline/baselines` | Keep the current screenshots as one version’s look | mcp:write, console session |
| GET | `/v1/admin/releases` | List releases | mcp:read, console session |
| GET | `/v1/admin/releases/deploys` | What is live, and what each deploy carried | mcp:read, console session |
| GET | `/v1/admin/reports` | List recent reports | mcp:read, console session |
| GET | `/v1/admin/reports/{id}` | Get a single report | mcp:read, console session |
| GET | `/v1/admin/reports/{id}/fix-context` | What a coding agent needs to fix one report | mcp:read, console session |
| POST | `/v1/admin/telegram/bind-code` | Mint a one-time /start code that binds a Telegram chat to this project (10 min) | console session |
| DELETE | `/v1/admin/telegram/bindings/{chatId}` | Unbind a Telegram chat from this project | console session |
| POST | `/v1/admin/telegram/setup` | Register the telegram-webhook function with the project bot (setWebhook + secret token) | console session |
| GET | `/v1/admin/telegram/status` | Telegram inbox status: token saved, webhook registered, bound chats | console session |
| GET | `/v1/health` | Liveness: is the API up (no key needed) | none |
| POST | `/v1/ingest/metrics` | Code-health and bundle-size metrics from CI (feeds the code_health gate) | report:write |
| POST | `/v1/ingest/recipe/events` | Tell Mushi Mushi that a build, a deploy or a release happened | report:write |
| POST | `/v1/ingest/runner` | Runner host heartbeat or job memory sample (`mushi runner heartbeat`, runner job hooks) | runner:write |
| POST | `/v1/ingest/spans` | Backend OpenTelemetry-style spans, joined to reports by trace id | report:write |
| POST | `/v1/intake/voice` | Voice intake — transcript or audio → report (+ draft-PR confirmation gate) | voice:write, console session |
| GET | `/v1/intake/voice/{id}` | Voice intake — one session | mcp:read, voice:write, console session |
| POST | `/v1/intake/voice/{id}/cancel` | Voice intake — cancel an awaiting_confirm session (nothing is dispatched) | voice:write, console session |
| POST | `/v1/intake/voice/{id}/confirm` | Voice intake — confirm the verbatim transcript and dispatch the draft-PR fix | voice:write, console session |
| GET | `/v1/intake/voice/sessions` | Voice intake — list recent sessions for the project | mcp:read, voice:write, console session |
| POST | `/v1/intake/voice/upload-url` | Voice intake — mint a signed upload URL into the private voice-intake bucket | voice:write, console session |
| GET | `/v1/notifications` | The reporter’s updates as a list | report:write |
| POST | `/v1/notifications/{id}/read` | Mark one update as read | report:write |
| POST | `/v1/ops/events` | Record one operational event from an app server (payment, release, alert) and post it to the team Slack | ops:write |
| POST | `/v1/ops/slack/commands` | The team's Slack slash command (status, sales, releases, alerts, bugs, ci, apps, mute, unmute, help) | none |
| POST | `/v1/ops/slack/interactions` | Ops message buttons: Acknowledge, Mute 24h | none |
| DELETE | `/v1/push/subscriptions` | Web Push — unregister one or all devices of the signed-in user | console session |
| GET | `/v1/push/subscriptions` | Web Push — the devices registered for the signed-in user | console session |
| POST | `/v1/push/subscriptions` | Web Push — register this device for the signed-in console user | console session |
| POST | `/v1/push/test` | Web Push — send a test notification to every device registered for the signed-in user | console session |
| GET | `/v1/push/vapid-public-key` | Web Push — the applicationServerKey the browser needs before it can subscribe | none |
| GET | `/v1/reporter/feature-board` | Feature requests people can vote on | report:write |
| POST | `/v1/reporter/feature-board/{id}/vote` | Vote for a feature request, or take the vote back | report:write |
| GET | `/v1/reporter/notification-prefs` | How the reporter wants to hear about updates | report:write |
| PUT | `/v1/reporter/notification-prefs` | Change how the reporter hears about updates | report:write |
| POST | `/v1/reporter/notifications/read-all` | Mark all of the reporter’s updates as read | report:write |
| DELETE | `/v1/reporter/push-subscriptions` | Stop push notifications to one browser | report:write |
| POST | `/v1/reporter/push-subscriptions` | Send updates to this browser as push notifications | report:write |
| GET | `/v1/reporter/reports` | The reporter’s own reports | report:write |
| GET | `/v1/reporter/reports/{id}` | One of the reporter’s reports, with what happened to it | report:write |
| GET | `/v1/reporter/reports/{id}/comments` | Messages on one of the reporter’s reports | report:write |
| POST | `/v1/reporter/reports/{id}/read` | Mark one report’s updates as read | report:write |
| POST | `/v1/reporter/reports/{id}/reopen` | Say that a closed report is not fixed | report:write |
| POST | `/v1/reporter/reports/{id}/reply` | Reply as the reporter, or say whether the fix works | report:write |
| GET | `/v1/reporter/updates` | How many updates are unread, and three of them: answers from a person first, then the newest | report:write |
| POST | `/v1/reports` | File one bug report | report:write |
| GET | `/v1/reports/{id}/status` | Status of one report this project filed | report:write |
| POST | `/v1/reports/batch` | File up to 10 reports in one call (offline queues) | report:write |
| GET | `/v1/reports/by-trace` | Reports that share a W3C or Sentry trace id (Sentry → Mushi Mushi deep links) | report:write |
| POST | `/v1/sdk/activity` | Send what a person did in the app, for points | report:write |
| POST | `/v1/sdk/assistant` | Ask the in-app assistant | report:write |
| GET | `/v1/sdk/config` | Runtime widget config the console set for this project (the SDK merges it over its own defaults) | report:write |
| POST | `/v1/sdk/discovery` | Tell Mushi Mushi which page was opened | report:write |
| POST | `/v1/sdk/events` | Send product events | report:write |
| GET | `/v1/sdk/hall-of-fame` | The board of contributors | report:write |
| DELETE | `/v1/sdk/me` | Delete a person | report:write |
| GET | `/v1/sdk/me/consent` | What a person answered about rewards | report:write |
| POST | `/v1/sdk/me/consent` | Save a person’s yes or no to rewards | report:write |
| GET | `/v1/sdk/me/credits` | Releases that thank a person | report:write |
| GET | `/v1/sdk/me/export` | A copy of what is stored about a person | report:write |
| GET | `/v1/sdk/me/history` | What earned a person points | report:write |
| GET | `/v1/sdk/me/points` | A person’s points and tier | report:write |
| GET | `/v1/sdk/me/tier` | A person’s tier | report:write |
| POST | `/v1/sdk/session` | Start, continue or end a visit | report:write |
| POST | `/v1/security/results` | Send the result of a security scan from CI | mcp:write |
| GET | `/v1/sync/ingest-setup` | Is ingest wired up: key, first report, SDK heartbeat (any project key; what `mushi doctor` and diagnose_setup read) | none |
| GET | `/v1/sync/lessons` | Lessons: rules learned from repeated bugs, for your editor to read before a fix | mcp:read |
| GET | `/v1/sync/lessons/{id}` | One lesson | mcp:read |
| GET | `/v1/sync/reports` | List this project’s reports, newest first | mcp:read |
| GET | `/v1/sync/reports/{id}` | One report with its diagnosis | mcp:read |
| POST | `/v1/sync/reports/{id}/reply` | Reply to the person who filed the report (mcp:write) | mcp:write |
| GET | `/v1/sync/reports/{id}/timeline` | Everything that happened on one report, oldest first | mcp:read |
| GET | `/v1/sync/stats` | Report counts by status and severity | mcp:read |
| GET | `/v1/sync/two-way-health` | Reporter two-way health: latest SDK heartbeat, unread reporter notifications, admin replies in the last 7 days | mcp:read |
| GET | `/v1/sync/whoami` | Which project this key belongs to, with report counts and linked repos (any project key) | none |
| POST | `/v1/ux/captures/build-ready` | Tell Mushi Mushi that the app’s debug build is ready for screenshots | mcp:write, console session |
| POST | `/v1/webhooks/slack/commands` | Slack slash command /mushi voice \<text\> \| list \| open \<id\> \| resolve \<id\> \| help | none |
| POST | `/v1/webhooks/slack/events` | Slack Events API receiver (url_verification, message with audio files[], file_shared) | none |

## Every other route

Grouped by path. "Served by" names the edge function; the API forwards to it, so every route uses the same base URL.

### admin/activation

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/activation` | API key or console session | `contract-debt` | api |

### admin/approvals

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/approvals` | API key or console session | `console-only` | api |
| GET | `/v1/admin/approvals/{id}` | API key or console session | `contract-debt` | api |

### admin/auth

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/auth/manifest` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/admin/auth/register` | API key or console session | `no-known-caller` | api |

### admin/billing

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/billing` | API key or console session | `contract-debt` | api |
| PUT | `/v1/admin/billing/alert-email` | API key or console session | `console-only` | api |
| PUT | `/v1/admin/billing/spend-cap` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/billing/stats` | API key or console session | `contract-debt` | api |

### admin/bootstrap

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/bootstrap` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |

### admin/byok

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/byok/credits` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/byok/health` | API key or console session | `no-known-caller` | api-repo |
| GET | `/v1/admin/byok/keys` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/byok/keys` | API key or console session | `contract-debt` | api-repo |
| DELETE | `/v1/admin/byok/keys/{keyId}` | API key or console session | `contract-debt` | api-repo |
| PATCH | `/v1/admin/byok/keys/{keyId}` | API key or console session | `console-only` | api-repo |
| PUT | `/v1/admin/byok/keys/{keyId}/expiry` | API key or console session | `console-only` | api-repo |
| PATCH | `/v1/admin/byok/keys/{keyId}/scope` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/byok/keys/{keyId}/scope` | API key or console session | `console-only` | api-repo |
| PATCH | `/v1/admin/byok/keys/{keyId}/spend-down` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/byok/keys/{keyId}/test` | API key or console session | `contract-debt` | api-repo |
| PUT | `/v1/admin/byok/keys/{keyId}/usage-meter` | API key or console session | `console-only` | api-more |
| GET | `/v1/admin/byok/spend-down` | API key or console session | `contract-debt` | api-ext |

### admin/ci

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/ci/bill` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/bill` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/compare` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/cost-fix-bundles/{id}` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/cost-fix-rollout` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/cost-fix-rollout` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/cost-fixes` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/cost-fixes` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/cost-fixes/{id}` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/jobs/{id}/cancel` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/ci/jobs/{id}/debug` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/ci/jobs/{id}/explain` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/ci/jobs/{id}/rerun` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/ci/overview` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/ci/placement` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/placement/preview` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/placement/requests` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/ci/placement/requests/{id}/revert` | API key or console session | `contract-debt` | api-ext |

### admin/code-health

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/code-health` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/code-health/stats` | API key or console session | `contract-debt` | api-repo |

### admin/codebase

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/codebase/upload` | Project API key | `contract-debt` | api |

### admin/dashboard

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/dashboard` | API key or console session | `contract-debt` | api |

### admin/doctor

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/doctor` | API key or console session | `contract-debt` | api-ext |

### admin/events

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/events/funnel` | API key or console session | `contract-debt` | api-ext, api-work |
| GET | `/v1/admin/events/paths` | API key or console session | `contract-debt` | api-ext, api-work |
| GET | `/v1/admin/events/summary` | API key or console session | `contract-debt` | api-ext, api-work |

### admin/feature-board

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/feature-board` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/feature-board/{id}` | API key or console session | `no-known-caller` | api-ext |
| GET | `/v1/admin/feature-board/{id}/comments` | API key or console session | `no-known-caller` | api-ext |
| GET | `/v1/admin/feature-board/stats` | API key or console session | `no-known-caller` | api-ext |

### admin/findings

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/findings/{findingId}` | API key or console session | `contract-debt` | api-repo |

### admin/fixes

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/fixes` | API key or console session | `contract-debt` | api |
| PATCH | `/v1/admin/fixes/{id}` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/fixes/{id}/ci/rerun` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/fixes/{id}/local-followup` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/fixes/{id}/local-followup/done` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/fixes/{id}/merge` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/fixes/{id}/refresh-ci` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/fixes/{id}/review` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/fixes/{id}/timeline` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/fixes/{id}/verify` | API key or console session | `contract-debt` | api-ext |

### admin/fresh-eyes

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/fresh-eyes/test-account` | API key or console session | `contract-debt` | api-loop |

### admin/fullstack-audit

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/fullstack-audit/stats` | API key or console session | `console-only` | api-ext |

### admin/graph

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/graph/blast-radius/{nodeId}` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/graph/node/{nodeId}` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/graph/traverse` | API key or console session | `contract-debt` | api |

### admin/growth

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/growth/daily` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/growth/funnel` | API key or console session | `contract-debt` | api-repo |

### admin/health-checks

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/health-checks` | API key or console session | `contract-debt` | api-ext |

### admin/integrations

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/integrations/health` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/integrations/platform` | API key or console session | `contract-debt` | api |
| PUT | `/v1/admin/integrations/platform/{kind}` | API key or console session | `contract-debt` | api |

### admin/inventory

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/inventory/{projectId}` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/agents.md` | API key or console session | `no-known-caller` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/diff` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/discovery` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/gates/run` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/map-from-live` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/map-runs` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/proposals` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/proposals/{id}` | API key or console session | `console-only` | api-ext |
| PATCH | `/v1/admin/inventory/{projectId}/proposals/{id}` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/proposals/{id}/accept` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/proposals/{id}/discard` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/propose` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/reconcile` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/settings` | API key or console session | `console-only` | api-ext |
| PATCH | `/v1/admin/inventory/{projectId}/settings` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/status-history` | API key or console session | `console-only` | api-ext |
| PATCH | `/v1/admin/inventory/{projectId}/stories/{qaStoryId}/approval` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/stories/{storyNodeId}/generate-test` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/stories/pending-review` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/synthetic/{actionNodeId}/history` | API key or console session | `console-only` | api-ext |
| POST | `/v1/admin/inventory/{projectId}/test-gen/from-report/{reportId}` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/inventory/{projectId}/user-stories` | API key or console session | `console-only` | api-ext |

### admin/judge

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/judge/run` | API key or console session | `contract-debt` | api |

### admin/lessons

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/lessons` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/lessons/query` | API key or console session | `contract-debt` | api-loop |

### admin/linear-oauth

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| DELETE | `/v1/admin/linear-oauth/disconnect` | API key or console session | `contract-debt` | api |

### admin/mcp

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/mcp/account-overview` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/mcp/logs/{projectId}` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/mcp/projects` | API key or console session | `contract-debt` | api-more |

### admin/orgs

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/orgs/{orgId}/accounts` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/orgs/{orgId}/accounts` | API key or console session | `contract-debt` | api-loop |
| DELETE | `/v1/admin/orgs/{orgId}/accounts/{id}` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/orgs/{orgId}/accounts/{id}` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/accounts/export` | API key or console session | `contract-debt` | api-loop |
| PUT | `/v1/admin/orgs/{orgId}/break-even/apps/{projectId}` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/orgs/{orgId}/break-even/lines` | API key or console session | `repo-script` | api-loop |
| PUT | `/v1/admin/orgs/{orgId}/break-even/overrides` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/break-even/sources` | API key or console session | `repo-script` | api-loop |
| PUT | `/v1/admin/orgs/{orgId}/break-even/team` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/connector-actions` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/orgs/{orgId}/connector-actions` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/orgs/{orgId}/connectors` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/digest` | API key or console session | `console-only` | api-repo |
| PATCH | `/v1/admin/orgs/{orgId}/domains/{id}` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/funnel` | API key or console session | `contract-debt` | api-work |
| PUT | `/v1/admin/orgs/{orgId}/funnel` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/orgs/{orgId}/monetization` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/orgs/{orgId}/portfolio` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/orgs/{orgId}/portfolio/changes` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/orgs/{orgId}/portfolio/findings` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/orgs/{orgId}/portfolio/resources` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/orgs/{orgId}/project-groups` | API key or console session | `contract-debt` | api-more |
| POST | `/v1/admin/orgs/{orgId}/project-groups` | API key or console session | `contract-debt` | api-more |
| DELETE | `/v1/admin/orgs/{orgId}/project-groups/{gid}` | API key or console session | `contract-debt` | api-more |
| PATCH | `/v1/admin/orgs/{orgId}/project-groups/{gid}` | API key or console session | `contract-debt` | api-more |
| PUT | `/v1/admin/orgs/{orgId}/project-groups/{gid}/projects` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/orgs/{orgId}/radar` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/orgs/{orgId}/releases` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/orgs/{orgId}/spend` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/orgs/{orgId}/spend/imports` | API key or console session | `contract-debt` | api-repo |
| DELETE | `/v1/admin/orgs/{orgId}/spend/imports/{importId}` | API key or console session | `contract-debt` | api-repo |

### admin/privacy-status

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/privacy-status` | API key or console session | `contract-debt` | api-repo |

### admin/projects

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/projects/{id}/audit` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/autofix` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/projects/{id}/autofix/toggle` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/projects/{id}/codebase/analyze` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/analyze/{jobId}` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/chat` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/chat/stream` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/chat/threads` | API key or console session | `console-only` | api-repo |
| DELETE | `/v1/admin/projects/{id}/codebase/chat/threads/{threadId}` | API key or console session | `console-only` | api-repo |
| PATCH | `/v1/admin/projects/{id}/codebase/chat/threads/{threadId}` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/chat/threads/{threadId}/messages` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/diagram` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/diagram` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/diagram/overlay` | API key or console session | `contract-debt` | api-repo |
| DELETE | `/v1/admin/projects/{id}/codebase/diagram/publish` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/diagram/publish` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/diagram/publish-preview` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/digest` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/domains` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/impact` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/knowledge/graph` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/search` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/projects/{id}/codebase/settings` | API key or console session | `console-only` | api-repo |
| PATCH | `/v1/admin/projects/{id}/codebase/settings` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/summary` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/summary` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/tour` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/codebase/wiki/sources` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/wiki/sources` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{id}/codebase/wiki/sources/{sourceId}/retry` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/design` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{id}/design/changes` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/design/deviance` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/design/deviance/run` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/design/directions` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{id}/design/dispatch-findings` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/design/excerpt` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/design/settings` | API key or console session | `contract-debt` | api-repo |
| PUT | `/v1/admin/projects/{id}/design/settings` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/design/tokens` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/evolution-history` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/fixes/dry-run` | API key or console session | `console-only` | api |
| GET | `/v1/admin/projects/{id}/ingest-setup` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/projects/{id}/journeys` | API key or console session | `contract-debt` | api-ext |
| PUT | `/v1/admin/projects/{id}/journeys/recording` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/projects/{id}/journeys/scan` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/local-followups` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/preflight` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/projects/{id}/privacy-status` | API key or console session | `no-known-caller` | api-repo |
| GET | `/v1/admin/projects/{id}/radar` | API key or console session | `contract-debt` | api-more |
| POST | `/v1/admin/projects/{id}/radar/run` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/projects/{id}/recipe` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/recipe/changes` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/recipe/changes/{jobId}` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/recipe/changes/{jobId}/stream` | API key or console session | `console-only` | api-ext |
| GET | `/v1/admin/projects/{id}/recipe/drift` | API key or console session | `contract-debt` | api-more |
| GET | `/v1/admin/projects/{id}/recipe/elements/{element}` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{id}/recipe/history` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{id}/recipe/refresh` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/recipe/sources` | API key or console session | `contract-debt` | api-ext |
| PUT | `/v1/admin/projects/{id}/releases/{rid}/commit` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/projects/{id}/releases/{rid}/kit` | API key or console session | `contract-debt` | api-loop |
| PUT | `/v1/admin/projects/{id}/releases/{rid}/kit` | API key or console session | `console-only` | api-loop |
| DELETE | `/v1/admin/projects/{id}/releases/{rid}/kit/assets/{aid}` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{id}/releases/{rid}/kit/assets/{aid}/finalize` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/releases/{rid}/kit/export` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/releases/{rid}/kit/refresh` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{id}/releases/{rid}/kit/store-upload` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/releases/{rid}/kit/uploads` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{id}/repo-cleanup` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/repo-cleanup/requests` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/repo-cleanup/restore` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/reports` | API key or console session | `contract-debt` | api-repo |
| PUT | `/v1/admin/projects/{id}/reports/{reportId}/evidence` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{id}/sdk-config` | API key or console session | `contract-debt` | api |
| PUT | `/v1/admin/projects/{id}/sdk-config` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/projects/{id}/security-proof` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{id}/security-workflow` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{id}/sentry/import` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/setup` | API key or console session | `worker` | api |
| POST | `/v1/admin/projects/{id}/setup` | API key or console session | `worker` | api |
| GET | `/v1/admin/projects/{id}/store` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/store/review` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{id}/store/reviews` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{id}/store/reviews/pull` | API key or console session | `contract-debt` | api-loop |
| PUT | `/v1/admin/projects/{id}/store/reviews/settings` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{id}/upkeep` | API key or console session | `worker` | api-work |
| POST | `/v1/admin/projects/{id}/upkeep/items` | API key or console session | `worker` | api-work |
| POST | `/v1/admin/projects/{id}/upkeep/jobs/{jobId}/give-back` | API key or console session | `worker` | api-work |
| POST | `/v1/admin/projects/{id}/upkeep/jobs/{jobId}/prove` | API key or console session | `worker` | api-work |
| POST | `/v1/admin/projects/{id}/upkeep/jobs/{jobId}/send` | API key or console session | `worker` | api-work |
| POST | `/v1/admin/projects/{id}/upkeep/next` | API key or console session | `worker` | api-work |
| GET | `/v1/admin/projects/{id}/verify-workflow` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{id}/vulnerabilities` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{id}/vulnerabilities/scan` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/projects/{pid}/fresh-eyes` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{pid}/fresh-eyes` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{pid}/fresh-eyes/{runId}` | API key or console session | `console-only` | api-loop |
| PUT | `/v1/admin/projects/{pid}/fresh-eyes/{runId}` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/fresh-eyes/{runId}/findings` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/fresh-eyes/{runId}/uploads` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{pid}/integrations` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/projects/{pid}/integrations/discord/test` | API key or console session | `console-only` | api |
| POST | `/v1/admin/projects/{pid}/integrations/probe/{kind}` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/projects/{pid}/integrations/slack/test` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/projects/{pid}/integrations/teams/test` | API key or console session | `console-only` | api |
| GET | `/v1/admin/projects/{pid}/personas` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/personas` | API key or console session | `console-only` | api-loop |
| DELETE | `/v1/admin/projects/{pid}/personas/{id}` | API key or console session | `console-only` | api-loop |
| PATCH | `/v1/admin/projects/{pid}/personas/{id}` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/projects/{pid}/pull-requests` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{pid}/qa-coverage` | API key or console session | `contract-debt` | api-ext |
| POST | `/v1/admin/projects/{pid}/qa-stories/{sid}/run` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{pid}/qa-stories/{sid}/runs` | API key or console session | `contract-debt` | api-ext |
| GET | `/v1/admin/projects/{pid}/safety` | API key or console session | `console-only` | api-loop |
| POST | `/v1/admin/projects/{pid}/sdk-upgrade` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{pid}/sdk-upgrade/{id}/stream` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{pid}/sdk-upgrade/{id}/sync` | API key or console session | `console-only` | api-repo |
| GET | `/v1/admin/projects/{pid}/timeline` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/projects/{pid}/timeline/baselines/{id}` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/projects/{pid}/timeline/run-plan` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/projects/{pid}/timeline/settings` | API key or console session | `console-only` | api-loop |
| GET | `/v1/admin/projects/{pid}/timeline/surfaces/{key}` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/projects/{pid}/ux-runs` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{pid}/ux-runs/{runId}` | API key or console session | `contract-debt` | api-repo |
| PUT | `/v1/admin/projects/{pid}/ux-runs/{runId}` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{pid}/ux-runs/{runId}/pull-request` | API key or console session | `console-only` | api-repo |
| POST | `/v1/admin/projects/{pid}/ux-runs/{runId}/surfaces/{key}/report` | API key or console session | `contract-debt` | api-repo |
| POST | `/v1/admin/projects/{pid}/ux-runs/{runId}/uploads` | API key or console session | `contract-debt` | api-repo |
| GET | `/v1/admin/projects/{pid}/ux-scorecard` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/projects/{pid}/ux-scorecard` | API key or console session | `console-only` | api-loop |
| PUT | `/v1/admin/projects/{pid}/ux-scorecard/{runId}` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/ux-scorecard/{runId}/file` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/ux-scorecard/{runId}/group` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/ux-scorecard/{runId}/score` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/projects/{pid}/ux-scorecard/{runId}/uploads` | API key or console session | `contract-debt` | api-loop |

### admin/query

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/query` | API key or console session | `contract-debt` | api |

### admin/releases

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| DELETE | `/v1/admin/releases/{id}` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/releases/{id}` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/releases/{id}` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/releases/{id}/publish` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/releases/auto-release` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/releases/draft` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/releases/stats` | API key or console session | `contract-debt` | api-loop |

### admin/repo

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/repo/repos` | API key or console session | `contract-debt` | api |

### admin/reporter-outbox

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/reporter-outbox` | API key or console session | `contract-debt` | api-loop |
| PATCH | `/v1/admin/reporter-outbox/{id}` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/reporter-outbox/{id}/discard` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/reporter-outbox/{id}/release` | API key or console session | `contract-debt` | api-loop |

### admin/reporter-updates-mode

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/reporter-updates-mode` | API key or console session | `console-only` | api-loop |

### admin/reports

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| PATCH | `/v1/admin/reports/{id}` | API key or console session | `contract-debt` | api |
| GET | `/v1/admin/reports/{id}/blast-radius` | API key or console session | `no-known-caller` | api |
| GET | `/v1/admin/reports/{id}/replay-url` | API key or console session | `console-only` | api |
| POST | `/v1/admin/reports/{id}/reply` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/reports/{id}/request-info` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/reports/{id}/timeline` | API key or console session | `contract-debt` | api |
| POST | `/v1/admin/reports/similarity` | API key or console session | `contract-debt` | api |

### admin/rewards

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/admin/rewards/bonus-points` | API key or console session | `contract-debt` | api-loop |
| GET | `/v1/admin/rewards/leaderboard` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/admin/rewards/set-tier` | API key or console session | `contract-debt` | api-loop |

### admin/settings

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/settings` | API key or console session | `contract-debt` | api |

### admin/skills

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/skills` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/skills/{slug}` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/skills/cloud-readiness` | API key or console session | `console-only` | api-work |
| GET | `/v1/admin/skills/pipelines` | API key or console session | `contract-debt` | api-work |
| POST | `/v1/admin/skills/pipelines` | API key or console session | `contract-debt` | api-work |
| DELETE | `/v1/admin/skills/pipelines/{id}` | API key or console session | `console-only` | api-work |
| GET | `/v1/admin/skills/pipelines/{id}` | API key or console session | `contract-debt` | api-work |
| POST | `/v1/admin/skills/pipelines/{runId}/start` | API key or console session | `no-known-caller` | api-work |
| POST | `/v1/admin/skills/pipelines/{runId}/steps/{stepIndex}/checkin` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/skills/sources` | API key or console session | `contract-debt` | api-work |
| POST | `/v1/admin/skills/sources` | API key or console session | `console-only` | api-work |
| DELETE | `/v1/admin/skills/sources/{id}` | API key or console session | `console-only` | api-work |
| POST | `/v1/admin/skills/sources/{id}/sync` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/skills/stats` | API key or console session | `console-only` | api-work |

### admin/stats

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/stats` | API key or console session | `contract-debt` | api |

### admin/two-way-health

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/two-way-health` | API key or console session | `contract-debt` | api |

### admin/work

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/admin/work/code-audit/backlog` | API key or console session | `contract-debt` | api-work |
| POST | `/v1/admin/work/code-audit/collapse` | API key or console session | `contract-debt` | api-work |
| POST | `/v1/admin/work/key` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/work/lanes` | API key or console session | `contract-debt` | api-work |
| GET | `/v1/admin/work/stats` | API key or console session | `console-only` | api-work |

### agent-card

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/agent-card` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |

### cli

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/cli/auth/device/start` | No API key (some check a signed token or a signature inside) | `no-api-key` | api, api-repo |
| POST | `/v1/cli/auth/device/token` | No API key (some check a signed token or a signature inside) | `no-api-key` | api, api-repo |
| POST | `/v1/cli/funnel` | No API key (some check a signed token or a signature inside) | `no-api-key` | api, api-repo |

### content-quality

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/content-quality` | Project API key | `contract-debt` | api-more |
| POST | `/v1/content-quality/callback` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-more |

### design-assets

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/design-assets/{projectId}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |

### discovery

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/.well-known/agent-card` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/.well-known/agent-card.json` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/.well-known/mcp/server-card.json` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/health` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/health/ready` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/openapi.json` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |

### ingest

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/ingest/ai-scan` | API key or console session | `contract-debt` | api-more |
| POST | `/v1/ingest/radar` | Project API key | `contract-debt` | api-more |
| POST | `/v1/ingest/recipe` | Project API key | `contract-debt` | api-more |
| POST | `/v1/ingest/recipe/csv` | API key or console session | `contract-debt` | api-more |

### invitations

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/invitations/preview` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |

### marketplace

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/marketplace/plugins` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |

### mcp-oauth

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/mcp-oauth/authorize` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/mcp-oauth/register` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/mcp-oauth/token` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |

### openapi.json

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/openapi.json` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |

### public

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/public/diagrams/{owner}/{repo}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/email/unsubscribe` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/public/email/unsubscribe` | No API key (checked inside the route) | `no-api-key` | api |
| GET | `/v1/public/marketplace/apps` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/marketplace/apps/{slug}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/marketplace/leaderboard` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| POST | `/v1/public/page-view` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-ext |
| GET | `/v1/public/production-check` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| POST | `/v1/public/production-check` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/production-check/{id}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/reporter/email/unsubscribe` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/public/reporter/email/unsubscribe` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/v1/public/reporter/email/verify` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/public/reporter/email/verify` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/v1/public/roadmap/{projectSlug}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| POST | `/v1/public/roadmap/{projectSlug}/{id}/vote` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/public/scoreboard` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-ext |
| GET | `/v1/public/tester-leaderboard` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-more |

### region

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/region/resolve` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |

### reputation

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/reputation` | Project API key | `no-known-caller` | api |

### schemas

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/schemas` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |
| GET | `/v1/schemas/{name}` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-repo |

### sdk

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/sdk/erase-subject` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/sdk/export-subject` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| GET | `/v1/sdk/latest-version` | No API key (some check a signed token or a signature inside) | `no-api-key` | api |
| POST | `/v1/sdk/me/payout/onboard` | Project API key | `contract-debt` | api-loop |
| GET | `/v1/sdk/me/payout/status` | Project API key | `no-known-caller` | api-loop |

### sourcemaps

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| GET | `/v1/sourcemaps` | Project API key | `contract-debt` | api |
| POST | `/v1/sourcemaps` | Project API key | `contract-debt` | api |

### sync

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/sync/codebase/upload` | Project API key | `contract-debt` | api |
| PATCH | `/v1/sync/reports/{id}` | Project API key | `contract-debt` | api |

### tester

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/tester/magic-link` | No API key (some check a signed token or a signature inside) | `no-api-key` | api-more |

### ux

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/ux/captures` | API key or console session | `contract-debt` | api-loop |
| POST | `/v1/ux/captures/{runId}/coverage` | API key or console session | `worker` | api-loop |

### webhooks

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/webhooks/fine-tuning/openai` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api-repo |
| POST | `/v1/webhooks/github` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api |
| GET | `/v1/webhooks/github/app-authorize` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api-ext |
| GET | `/v1/webhooks/github/app-installation` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api |
| POST | `/v1/webhooks/sentry` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api |
| POST | `/v1/webhooks/sentry/seer` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api |
| GET | `/v1/webhooks/slack/oauth-callback` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api |
| POST | `/v1/webhooks/tremendous` | No API key (some check a signed token or a signature inside) | `webhook-receiver` | api-repo |

### worker

| Method | Path | Auth | Status | Served by |
| --- | --- | --- | --- | --- |
| POST | `/v1/worker/claim` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/claims/{id}/apk` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/claims/{id}/done` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/claims/{id}/findings` | API key or console session | `worker` | api-work |
| GET | `/v1/worker/claims/{id}/recheck` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/claims/{id}/recheck` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/claims/{id}/renew` | API key or console session | `worker` | api-work |
| POST | `/v1/worker/heartbeat` | API key or console session | `worker` | api, api-work |
| POST | `/v1/worker/revoke` | API key or console session | `worker` | api-work |
