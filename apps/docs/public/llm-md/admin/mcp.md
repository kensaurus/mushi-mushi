# Editor agents (MCP)

Source: https://kensaur.us/mushi-mushi/docs/admin/mcp

---
title: Editor agents (MCP)
description: The Editor agents page connects Cursor, Claude Code, Windsurf and other MCP clients to Mushi Mushi and lists the tools your agent can call from the editor.
---

# Editor agents (MCP): ask your editor what broke

**Route:** `/mcp` (sidebar: **Settings › Set up & connect › Editor agents**)

Wire Mushi Mushi into Cursor (now Grok Build), Claude Code, Windsurf, or any MCP client. Once connected,
your agent can read reports, pull fix context, and optionally dispatch fixes —
without leaving the editor.

The page has four tabs: **Summary**, **Setup**, **Catalog** and **Examples**. The
**Catalog** tab lists every tool the server has (**162 tools**, 8 resources, 6 prompts).
An editor gets 14 of them by default (the `core` set) and turns on the rest when it
asks, so the page says "14 on by default, 148 more if you ask". The numbers come from the
catalog itself (`_shared/mcp-tool-counts.ts`, checked by a test against `catalog.ts`).

**Summary** answers "is my editor connected?": the line at the top says how many editors called in the
last 7 days, and below it every editor key has a line from the day it was made to its last call, or
"Not used yet". A key that reaches another server address is said once, with the block to paste again.

---

## Quickstart

The **Setup** tab opens with a 3-step strip, **Get an agent talking in 60 seconds**. Step 1
shows complete when you already have an `mcp:read` key.

### 1. Generate an API key
Mint a key with **MCP read** (to browse) or **MCP read + write** (to dispatch fixes), or use **Add to Cursor**, which creates a key for you. This is separate from your app's SDK ingest key (`report:write`).

### 2. Paste the snippet
Copy the **Stdio (.cursor/mcp.json)** or **Hosted HTTP** block, or click **Add to Cursor** (or the button for your editor on [Connect](/admin/connect)) for a one-click deeplink. The deeplink includes `MUSHI_FEATURES=core`: twelve tools to start, and `find_tools` / `enable_toolset` turn on the rest.

### 3. Ask the agent
Restart your IDE, then ask: *"list mushi tools"* or *"call diagnose_setup"*. See [MCP quickstart](/quickstart/mcp) and [From a report to a fix](/quickstart/incident-loop).

---

## Install snippets

### `.cursor/mcp.json` (stdio — recommended)

```json
{
  "mcpServers": {
    "mushi-myproject": {
      "command": "npx",
      "args": ["-y", "@mushi-mushi/mcp@^0.43"],
      "env": {
        "MUSHI_API_ENDPOINT": "https://<your-ref>.supabase.co/functions/v1/api",
        "MUSHI_PROJECT_ID": "<your-project-id>",
        "MUSHI_API_KEY": "mushi_...",
        "MUSHI_FEATURES": "core"
      }
    }
  }
}
```

  There is no `--project-id` CLI flag on `@mushi-mushi/mcp`. Pass the project via **`MUSHI_PROJECT_ID`** in `env`. Server names use `mushi-<slug>` (admin deeplink) or bare `mushi` for legacy single-project configs.

When the app has a connected repo, the console's stdio and `.env.local` snippets leave
`MUSHI_PROJECT_ID` out: the server picks the app connected to the folder's git remote (or the
key's own app). A line under the snippet gives the id to add if it picks the wrong app. The
hosted HTTP block keeps `X-Mushi-Project-Id`, because the hosted server cannot read a git remote.

### Hosted HTTP (no local subprocess)

```json
{
  "mcpServers": {
    "mushi-http": {
      "type": "http",
      "url": "https://<your-ref>.supabase.co/functions/v1/mcp?features=core",
      "headers": {
        "X-Mushi-Api-Key": "mushi_...",
        "X-Mushi-Project-Id": "<your-project-id>"
      }
    }
  }
}
```

`core` is the default, with fourteen tools: the reported-bug loop, the one-prompt setup, and `find_tools` and
`enable_toolset` to turn on another group mid-session. The hosted server cannot change
a session, so there `find_tools` and `enable_toolset` return the server address to use.
Full catalog: append `?features=all` (or set `MUSHI_FEATURES=all` for stdio).
Chat connectors such as Lovable use `?features=vibe`, fourteen tools that keep the reply
and docs tools ([guide](/quickstart/lovable-mcp)). Claude on the web, Desktop and mobile
uses `?features=chat`: nineteen tools that only read, and the connection stays read-only whatever
the key allows; `?features=chat,probe` adds the run-now checks ([guide](/quickstart/claude)).
Before 2026-11-30 the default was
`triage,fixes,inventory,setup,docs`; that value still works.

---

## Connected apps

**Connected apps** lists every editor or AI app you signed in to Mushi Mushi
from (Claude, Claude Code, Cursor, VS Code): what it reaches, whether it can
make changes, and when it was last used. An app's Keys section on **Manage
apps** lists the ones that reach that app.

Click **Remove**, then confirm:

- Every key that app got from your sign-ins stops working at once, and its
  next token renewal is refused. To use it again, sign in from the app.
- If nobody else uses that app's sign-in, it is deleted too. If other people
  use it (Claude, or a shared editor sign-in), only your access ends, and the
  message says so.
- Each removed key gets an `api_key.revoked` row in the audit log, for every
  project it reached. If that row can't be written, nothing is removed.

---

## Key status

Two badges next to the strip show whether you have:
- **`mcp:read`** — required for read tools (reports, fix context, lessons, docs search)
- **`mcp:write`** — required for dispatch, merge, QA triggers, and other mutations

  Write tools mutate production data. Store `mcp:write` keys in IDE config or CI secrets — never in a frontend bundle that ships to end users.

---

## Tool catalogue (representative)

See the admin **Catalog** tab for the full list. Names below match `tools/call` exactly.

### Read tools (`mcp:read`)

| Tool | Description |
|------|-------------|
| `get_recent_reports` | List recent reports with status/category/severity filters |
| `get_report_detail` | Full report payload — logs, screenshot, classification |
| `get_fix_context` | One-shot fix brief — root cause, repro, blast radius |
| `get_similar_bugs` | pgvector nearest-neighbour duplicates |
| `search_reports` | Semantic + keyword search |
| `diagnose_setup` | Unified ingest + MCP + dispatch diagnosis |
| `search_mushi_docs` | Keyword search over Mushi Mushi documentation |
| `query_lessons` / `list_lessons` | Evolution-loop learning rules |
| `get_inventory` / `diff_inventory` | Inventory v2 snapshot and gate diff |

### Write tools (`mcp:write`)

| Tool | Description |
|------|-------------|
| `dispatch_fix` | Ask to dispatch a triaged report to the fix-worker; a person approves it first (`fixes:dispatch`) |
| `merge_fix` | Ask to squash-merge the fix PR; a person approves it first (`fixes:merge`) |
| `get_approval` | Read a request that waits for a person's OK ([Waiting for your OK](/admin/approvals)) |
| `transition_status` | Move a report through triage states |
| `run_qa_story` | Trigger a QA Coverage story run |
| `start_skill_pipeline` | Attach a skill pipeline to a report |

---

## Resources

| URI | Description |
|-----|-------------|
| `project://dashboard` | PDCA dashboard snapshot |
| `project://stats` | Report counts and severity breakdown |
| `mushi://activation` | Setup posture — SDK heartbeat, MCP, next action |
| `inventory://current` | Current inventory snapshot with gate status |
| `evolution://history` | Judge scores and lesson inductions (30 days) |
| `privacy://status` | BYOK / retention / region posture |

---

## Prompts

MCP prompts orchestrate multiple tools into a single agent turn:

| Prompt | Description |
|--------|-------------|
| `summarize_report_for_fix` | Build a fix plan from `get_fix_context` + blast radius before coding |
| `triage_next_steps` | Five-item priority list from dashboard + queue |
| `explain_judge_result` | Ship / iterate / dismiss from judge scores |
| `mushi_setup` | Diagnose blocked setup via activation + integration health |

---

## Use cases

1. **Incident loop** — `get_fix_context` → `summarize_report_for_fix` → paste into Cursor ([guide](/quickstart/incident-loop))
2. **Morning triage** — `get_recent_reports` + `triage_next_steps`
3. **PR-time lessons** — `query_lessons` before touching files
4. **Setup unblock** — `diagnose_setup` when reports don't appear
5. **Automated dispatch** — CI calls `dispatch_fix` on critical reports (requires `fixes:dispatch`; a person approves each dispatch)

---

## Related pages

- [Manage apps](/admin/projects): mint MCP API keys
- [Connect](/admin/connect): unified SDK + MCP install hub
- [MCP OAuth consent](/admin/mcp-auth): sign in from the editor instead of pasting a key
- [Use Mushi Mushi in Claude](/quickstart/claude): the custom connector for claude.ai, Desktop and mobile
- [SDKs → MCP](/sdks/mcp): `@mushi-mushi/mcp` package reference
- [MCP tools reference](/sdks/mcp-tools): full catalog from `catalog.ts`
- [Fix orchestrator](/concepts/fix-orchestrator): what happens after `dispatch_fix`
