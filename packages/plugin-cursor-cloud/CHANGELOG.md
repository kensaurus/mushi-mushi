# @mushi-mushi/plugin-cursor-cloud

## 0.7.1

### Patch Changes

- 04dea64: When a robot test fails, the agent now gets the name of the test and what failed; before, it read "unknown" and "(untitled)". Each test gets one agent, where every failed run used to start another one. No agent starts when a run ended without a result.

  Words that people wrote, such as the title of a report or the name of a test, now reach the agent in a marked block that it is told to read as data, not as its task.

## 0.7.0

### Minor Changes

- 0aa4edc: `model` is now required: the plugin refuses to start without one instead of running `composer-2.5`, so a Cursor agent never runs a model nobody chose.

## 0.6.6

### Patch Changes

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [366fe80]
  - @mushi-mushi/plugin-sdk@0.9.4

## 0.6.5

### Patch Changes

- f318574: npm descriptions and READMEs now say who each package is for. To add Mushi Mushi to an app, install `mushi-mushi`; the integration and tooling packages say when you need them, and the SDK READMEs show the matching `mushi-mushi/<framework>` import. No code changes.
- Updated dependencies [f318574]
  - @mushi-mushi/plugin-sdk@0.9.3

## 0.6.4

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/plugin-sdk@0.9.2

## 0.6.3

### Patch Changes

- 271abb8: Each plugin's npm page now says up front whether you need it: most of these integrations are built into Mushi Cloud, and the package is for a self-hosted Mushi or a custom server. Environment variables, commands and event names in the setup steps match the source.
- Updated dependencies [271abb8]
  - @mushi-mushi/plugin-sdk@0.9.1

## 0.6.2

### Patch Changes

- Updated dependencies [f48d15b]
  - @mushi-mushi/plugin-sdk@0.9.0

## 0.6.1

### Patch Changes

- f5e94ce: npm metadata. The author link on the npm page now points at an account that exists: the maintainer's GitHub profile, instead of a Bluesky handle that was never registered. The Node floor is `>=20.19.0`, the same as `@mushi-mushi/core`. The `funding` field is gone, because it pointed at a GitHub Sponsors page that is not enabled and `npm fund` listed a dead link.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/plugin-sdk@0.8.1

## 0.6.0

### Minor Changes

- 4af54f0: Move the Cursor Cloud Agent plugin to the Cursor Cloud Agents **v1** API (`POST /v1/agents` with top-level `autoCreatePR`, `repos[{ url, startingRef }]`, `model.id` and a deterministic `bc-<uuid>` `agentId` so a redelivered Mushi event answers `409 agent_id_conflict` instead of starting a second agent). `fix.requested` events that already carry `data.fix.externalAgentId` (Mushi's own `cursor_cloud` fix-worker path) are logged and skipped so one report never gets two agents. New optional `startingRef` / `apiBase` config; `workspaceId` and `maxIterations` are accepted but deprecated (v1 does not use them). README documents v0 vs v1.

### Patch Changes

- Updated dependencies [4af54f0]
  - @mushi-mushi/plugin-sdk@0.8.0

## 0.5.1

### Patch Changes

- 8544e22: Publish these packages with npm provenance attestations. They were the last four published packages still missing `publishConfig.provenance: true`, so their tarballs shipped without the Sigstore build-provenance signature every other `@mushi-mushi/*` package carries. Adding it brings them in line with the rest of the workspace and lets consumers verify them via `npm audit signatures`. No runtime or API changes.

## 0.5.0

### Minor Changes

- ae878a1: Add skill-driven triage pipelines — attach a Cursor agent-skill chain to any report and run it as a live pipeline.
  - **CLI**: new `mushi skills` (`list`, `show`, `sync`) and `mushi pipeline` (`start`, `watch`, `checkin`) command groups. Browse the synced skill catalog, start a pipeline for a report, print the composed run packet, and check step progress back in from the terminal or CI.
  - **MCP**: five new tools so a Cursor agent can close the loop without leaving the IDE — `list_skills` and `get_skill` (read), plus `start_skill_pipeline`, `get_pipeline_run`, and `checkin_pipeline_step` (write). Each tool now advertises the correct title and `readOnlyHint` from the shared catalog so MCP clients render the right UI.
  - **plugin-sdk**: new `skill_pipeline.step.dispatched` event. Plugins can subscribe to react when a pipeline step is dispatched in cloud mode; the event payload carries `{ runId, stepIndex, skillSlug, contextPacket, projectId }`.
  - **plugin-cursor-cloud**: handles `skill_pipeline.step.dispatched` by running the step's pre-composed context packet as a Cursor Cloud agent, storing the agent run id on the step, and checking the step back in. Emits a clear warning when `MUSHI_API_KEY` or `repoUrl` is unset so dispatches can no longer fail silently.

  The new CLI and MCP skill commands correctly unwrap the API response envelope, so run, skill, and pipeline payloads are always populated.

### Patch Changes

- Updated dependencies [ae878a1]
  - @mushi-mushi/plugin-sdk@0.7.0

## 0.4.0

### Minor Changes

- 0c66aa9: Cursor Cloud integration hardening — security, correctness, and `qa_story.failed` handler.

  ## `@mushi-mushi/plugin-cursor-cloud` — security & new event

  ### Breaking: mandatory `webhookSecret`

  `createCursorCloudPlugin` now requires an explicit `webhookSecret` option (or
  `MUSHI_PLUGIN_WEBHOOK_SECRET` env var). The previous behaviour derived the
  HMAC secret from `workspaceId`, making it trivially forgeable by anyone who
  knew the workspace. Existing self-hosted installs must add
  `MUSHI_PLUGIN_WEBHOOK_SECRET` to their env before upgrading.

  ### New: `qa_story.failed` event handler

  The plugin now dispatches a Cursor Cloud Agent run whenever a QA story run
  fails all its assertions. Configure `repoUrl` in the plugin options to enable.
  The agent is prompted to investigate the failing assertion and open a draft PR
  with a minimal fix.

  ### Fix: `createCursorAgentRun` response parsing

  Cursor's API returns `id` or `agentId` depending on the endpoint version.
  The plugin now accepts both fields so the returned `agentId` is never empty.

  ## `@mushi-mushi/agents` — REST path, correct MIME types, `workspaceId`/`maxIterations`

  ### Fix: switched from `@cursor/sdk` to Cursor REST API

  `CursorCloudAgent.generateFix` now calls `POST https://api.cursor.com/v0/agents`
  directly (same surface as the Marketplace plugin) and polls for completion.
  This ensures `workspaceId` and `maxIterations` from `project_settings` are
  forwarded to Cursor — the SDK `v1 Agent.create()` path did not expose those
  fields, making the "Max iterations" setting in Marketplace silently inert.

  ### Fix: IANA-compliant MIME types for artifacts

  `classifyArtifactPath` now maps:
  - `.jpg` → `image/jpeg` (was `image/jpg`, not a registered IANA type)
  - `.mov` → `video/quicktime` (was `video/mov`, not a registered IANA type)

  These incorrect values were persisted in `fix_attempts.cursor_artifacts` and
  caused any downstream code doing `mime === 'image/jpeg'` to miss screenshots.

  ### Fix: fail-fast for missing `workspaceId`

  `generateFix` now returns a descriptive failure immediately when
  `cursor_workspace_id` is not configured, instead of silently dispatching an
  incomplete agent run.

### Patch Changes

- Updated dependencies [0c66aa9]
  - @mushi-mushi/plugin-sdk@0.6.0

## 0.3.0

### Minor Changes

- **Breaking: mandatory `webhookSecret`** — `createCursorCloudPlugin` now requires
  `webhookSecret` (or `MUSHI_PLUGIN_WEBHOOK_SECRET` env var). The previous scheme
  derived the HMAC secret from `workspaceId`, making it trivially forgeable.
  Self-hosted installs must set `MUSHI_PLUGIN_WEBHOOK_SECRET` before upgrading.

- **New `qa_story.failed` event handler** — dispatches a Cursor Cloud Agent run
  when a QA story fails all assertions. Requires `repoUrl` in plugin options.
  The agent opens a draft PR with a targeted fix.

### Patch Changes

- Fix `createCursorAgentRun` response parsing to accept both `id` and `agentId`
  fields from Cursor's API response, preventing an empty agent ID on some endpoint
  versions.

## 0.2.0

### Minor Changes

- Cursor Cloud Agent integration — dispatch a Cursor Cloud Agent to auto-fix classified reports.

  ## New package: `@mushi-mushi/plugin-cursor-cloud`

  First-party Mushi Marketplace plugin that dispatches a Cursor Cloud Agent run when qualifying events fire (`report.classified`, `fix.requested`, `qa_story.failed`). The agent opens a signed draft PR automatically — no manual triage required.

  Install from Admin → Marketplace → Cursor Cloud Agent, supply your API key and workspace ID, and configure per-severity severity gating. The plugin calls the Cursor REST API directly (no `@cursor/sdk` peer dep needed at the call site — the SDK is node-only and used only in the Path B orchestrator).

  ## `@mushi-mushi/plugin-sdk` — new events

  Three new event names added to `MushiEventName`:
  - `fix.requested` — fires when a fix dispatch has been requested, before the agent launches.
  - `qa_story.failed` — fires when a QA story run fails all its assertions.
  - `qa_story.passed` — fires when a QA story run passes.

  Corresponding sample envelopes added to the `mushi-plugin simulate` CLI for local development.

  ## `@mushi-mushi/cli` — `mushi fix` command

  New `fix` verb for dispatching an agentic fix from the terminal:

  ```bash
  mushi fix <reportId> --agent cursor_cloud --model composer-latest --wait
  ```

  Options: `--agent`, `--model`, `--no-auto-pr`, `--wait` (polls until terminal state; exits non-zero on failure). Streams structured events to stdout — JSON when piped, human-readable in a TTY. Integrates cleanly with CI pipelines.

  ## `@mushi-mushi/mcp` — `dispatch_fix` Cursor Cloud support

  `dispatch_fix` tool extended with:
  - `agent` enum: `claude_code | codex | rest_worker | mcp | cursor_cloud`
  - `backend` alias (deprecated — prefer `agent`)
  - `cursorModel` optional override when `agent = cursor_cloud`
  - `outputSchema` returns `{ fixId, status, agentId?, runId?, prUrl? }` — typed output for modern MCP clients

  ## `@mushi-mushi/core` — `report:dispatched` event

  New `MushiEventType` value `'report:dispatched'` emitted by the Web SDK after a report is submitted if the backend auto-dispatched a Cursor Cloud Agent fix. Host pages can subscribe to show a toast or update the UI.

### Patch Changes

- Updated dependencies
  - @mushi-mushi/plugin-sdk@0.5.0
