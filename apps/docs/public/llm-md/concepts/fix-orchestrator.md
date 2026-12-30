# Fix drafts & PRs

Source: https://kensaur.us/mushi-mushi/docs/concepts/fix-orchestrator

---
title: Fix drafts & PRs
description: Fix dispatch in Mushi Mushi. A coding agent drafts the change, a draft pull request opens with a rationale, and an Opus review decides if it is ready to merge.
---

# Fix drafts & PRs

When you press **Fix it** on a bug in the console, Mushi Mushi has a coding
agent (Mushi Mushi's own fix-worker, Cursor (now Grok Build), or GitHub's agent) open a draft pull
request on your repo, with a rationale and CI status you can review before
merge.

## Flow

This is the way of Mushi Mushi's own fix-worker, the default. Cursor and GitHub's agent
get the same brief, but they work on their vendor's machines and open the pull request
themselves.

```mermaid
sequenceDiagram
  actor P as You (or automatic fixes)
  participant API
  participant W as fix-worker
  participant LLM as Your AI provider
  participant GH as GitHub
  participant Rev as agent-pr-review
  participant Mon as synthetic-monitor (post-PR probe)
  P->>API: dispatch a fix (report, optional inventory action)
  API->>W: queued job
  W->>W: find the inventory action, read the related files from the code index
  W->>LLM: report, diagnosis, files and expected outcome
  LLM-->>W: edits to files
  W->>GH: read the files the edits touch
  W->>W: apply the edits, check scope, size and expected outcome
  W->>GH: branch, commit, draft pull request
  W->>Rev: ask for a review of that commit
  W->>Mon: queue a probe when the report has an inventory action
  W-->>API: fix.proposed to your plugins
```

## Where a fix is written

| Who writes it | Where it runs | What it may do |
| --- | --- | --- |
| Mushi Mushi's own `fix-worker` | An edge function of the server | Runs no code from your repository and no commands. It reads files and opens the draft through the GitHub API |
| Cursor, GitHub's agent | The vendor's machines | What the vendor allows |
| `mushi work` | Your own computer | Works in a sandbox: [How local agents are isolated](/security/local-agents) |

There is no sandbox to choose for the first two. On your own server, the fix-worker needs
one setting, which every way to install it sets:
[What runs your fixes](/self-hosting/operate#what-runs-your-fixes).

## Agents in your own process

`packages/agents` in the repository has a Node orchestrator for people who run fix agents
themselves. Mushi Mushi Cloud doesn't use it, and it is not on npm. It knows three kinds of agent:

- **`McpFixAgent`** calls one MCP tool on your agent server (`mushi.generate_fix` by
  default) over JSON-RPC 2.0 and can follow a long task.
- **`RestFixWorkerAgent`** calls your REST endpoint (`POST /fix`, `GET /status`).
- **`CursorCloudAgent`** starts a [Cursor Cloud Agent](https://cursor.com/docs/cloud-agent)
  through `@cursor/sdk`. Cursor opens the draft pull request.

With `enableSandbox` the orchestrator also creates a sandbox at the app's
`sandbox_provider` (`e2b`, `modal`, `cloudflare`, or `local-noop`, the default) and
records it in `fix_sandbox_runs` and `fix_sandbox_events`. **The agent does not run inside
it.** It has the rights of the process that starts it, so isolate that process yourself.
What each provider does is in
[What runs your fixes](/self-hosting/operate#what-runs-your-fixes).

`CursorCloudAgent` receives the fix prompt (including spec context) and uses Cursor's
own tool suite inside the managed cloud environment.

## Credential scoping

The Mushi Mushi GitHub App only reaches the repositories you install it on. For each
GitHub call Mushi Mushi mints a short-lived installation token (GitHub expires it
after an hour); without the App it uses a token you stored for the project or
organization. The token is not narrowed to one repository or revoked when the
PR opens.

The PR stays a **draft**. `agent-pr-review` reviews it with Claude Opus on your
own Anthropic key and marks it ready (repos that skip CI on drafts then run their checks) when the verdict is merge
on that exact commit. When no review is possible (no Anthropic key, or the
review is turned off), a draft Mushi Mushi's own fix-worker opened falls back to its
model's own self-check instead. See [Agent PR review](/concepts/agent-pr-review).

## Spec traceability — `inventoryAction` end-to-end

Every fix carries the originating inventory `Action` from dispatch all
the way back to the admin UI. The 2026-05-09 release closed the
write-side U-turn that was the v2 system's biggest open issue.

### What the worker now does

1. **Recover the anchor.** The worker reads `inventory_action_node_id`
   from the dispatch row. If empty (legacy report or the caller didn't
   specify), it walks the `reports_against` graph edge that
   `classify-report` writes when it can match a report to an Action —
   then back-fills the dispatch row so the next consumer doesn't have
   to repeat the walk.
2. **Thread `expected_outcome` into the LLM prompt.** A Markdown block
   rendered by `renderSpecContext()` lists the action description,
   page, story, and every assertion in the contract. The reviewer
   prompt's question 4 explicitly asks the agent to preserve every
   assertion — drift is treated as a regression, not a stylistic note.
3. **Run `validateAgainstSpec` as a deterministic pre-PR gate.**
   Whatever it finds (for example, no changed file references the
   contract's required DB table, or none mentions the action's page
   route) is stored in `fix_attempts.spec_validation_warnings`, and the
   Fixes page shows it on the fix: "this fix didn't reference the
   inventory's required `users` table". In the fix-worker it never stops
   the pull request; the Node orchestrator refuses a diff that removes a
   `json_path` field the contract asserts on.
4. **Queue a targeted post-PR synthetic probe.** A marker `synthetic_runs`
   row scoped to `actionNodeId` is inserted the moment the PR opens.
   The synthetic-monitor cron drains the queue with priority on its
   next tick, runs an HTTP probe, and evaluates `expected_outcome`
   (`status_in` checks + JSONPath assertions) against the live action.
   The result is a real `synthetic_runs` row that flips the Action to
   `verified` or `regressed` in the admin UI within minutes of merge.

### `expected_outcome` shape

```yaml
expected_outcome:
  summary: 'POST /signup returns 200 and creates a user row'
  response:
    status_in: [200, 201]
    json_path:
      - { path: '$.user.id', op: 'exists' }
      - { path: '$.error', op: 'not_equals', value: 'rate_limited' }
  database:
    table: 'users'
    schema: 'public'
    expect: 'row_exists'
  ui:
    route_change_to: '/dashboard'
    visible_text: 'Welcome'
```

Every field is optional except `database.table` (when `database` is set). The
synthetic monitor evaluates the HTTP-side assertions today; database +
UI assertions are recorded as `unverified` until the Playwright crawler
runtime lands. See
[`/v1/schemas/expected-outcome.json`](/concepts/orchestrator-interop#json-schemas)
for the canonical JSON Schema.

### Carrying the anchor through external surfaces

| Surface | How the anchor flows |
| ------- | -------------------- |
| REST `POST /v1/admin/fixes/dispatch` | Optional `inventoryActionNodeId` field on the request body (UUID-validated) |
| MCP `dispatch_fix` tool | `inputSchema.properties.inventoryActionNodeId`; `get_fix_context` returns the full `inventory_action` (with `expected_outcome`) |
| A2A `POST /v1/a2a/tasks` | `input.inventoryActionNodeId` at create time; surfaced on every `GET /v1/a2a/tasks/:id` as `metadata.inventoryActionNodeId` |
| GitHub Action | `inventory-action-node-id` input on `command: dispatch-fix` |
