# MCP server for bug fixing in Cursor & Claude Code

Source: https://kensaur.us/mushi-mushi/docs/quickstart/mcp

---
title: MCP server for bug fixing in Cursor & Claude Code
description: Set up the Mushi Mushi MCP server with npx mushi-mushi setup. Read bug reports, get fix context, and dispatch fixes from Cursor, Claude Code or any MCP client.
---

# MCP server

Ask your editor what broke. Mushi Mushi answers there, with the report, the likely cause and how to fix it. The connection uses MCP, the standard way AI editors connect to outside tools.

- MCP is how your AI editor (Claude Code, VS Code or Cursor, now called Grok Build) talks to Mushi Mushi.
- Add the server in one click, sign in once in your browser. No key to paste.
- Then ask your editor about bugs: it gets the report, the diagnosis and a fix brief.

## Connect in three steps

### Add the Mushi Mushi server [#add-the-mushi-server]

One click:

Other editors: pick yours on the [Connect page](https://kensaur.us/mushi-mushi/docs/connect).
Or run one command:

```bash
# Claude Code
claude mcp add --transport http mushi "https://kensaur.us/mushi-mushi/hosted-mcp/"

# Cursor (writes .cursor/mcp.json)
npx mushi-mushi setup --ide cursor
```

### Sign in

The first time your editor calls Mushi Mushi, your browser opens. Sign in, pick which
projects it may see, and click **Approve**. In Claude Code, run `claude mcp login mushi`
(or `/mcp`) to start it.

**You'll see:** Mushi Mushi listed as connected in your editor's MCP settings.

### Ask your editor

Try *"list mushi tools"*, then *"Get the latest Mushi Mushi report and fix it."*

**You'll see:** the Mushi Mushi tools in the list, then a fix brief: the cause, the files to change and how to check it.

**Prefer your AI editor to do it?** Paste this into Cursor or Claude Code:

```text
Set up Mushi Mushi in this app. In the project folder, first run
`npx mushi-mushi --dry-run --yes` and tell me what it will change. Then run
`npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while
I approve it. It sends a test report at the end. If it prints code and names a
file, add the code there. Then run `npx mushi-mushi doctor` and tell me what it
reports. Last, run `npx mushi-mushi setup --ide cursor` (or `--ide claude`) so
you can read Mushi Mushi reports over MCP.
```

The rest of this page is detail: how sign-in works, manual config files,
the hosted transport for headless agents, and the tool list.

## How sign-in works (OAuth, no keys to copy)

The hosted MCP endpoint speaks the standard MCP OAuth flow (authorization
code + PKCE), so in clients that support MCP login you sign in and
**never copy a key**:

```bash
# Claude Code
claude mcp add --transport http mushi "https://kensaur.us/mushi-mushi/hosted-mcp/"
claude mcp login mushi   # or run /mcp inside a session and pick "mushi"
```

Your browser opens the console consent page. Sign in, choose what the
connection reaches, and click **Approve**:

| Choice | What the client gets | Revoke it from |
| --- | --- | --- |
| **One app** (the default: the app open in the console) | A project key (label `mcp-oauth`); needs owner or admin | **Manage apps** (the app's key list) |
| **Only the apps I pick** | An account key limited to the ticked apps | **Editor agents → Account keys** |
| **All my apps** (never preselected) | An account key that reaches every app you can reach, now and later | **Editor agents → Account keys** |

The connection is read only unless you tick **Also allow changes**. With no
app open in the console, nothing is preselected: pick one before you approve.

- **Tokens renew themselves.** The key a sign-in creates works for one hour;
  the client swaps a single-use refresh token for a new one before then, so
  you sign in once. Removing the app under **Editor agents → Connected apps**
  ends the connection (every key it got stops working), and the client must
  sign in again.
- **Connections made before the December 2026 sign-in update** had keys that
  never expired. Each now expires 30 days after that update, so sign in again
  once from your editor before then (in Claude Code, `/mcp`). The console's
  **Editor agents** page shows the date.
- Clients that publish a client metadata document (Claude and Claude Code do)
  use its URL as their client ID; other clients register automatically.
- An account key does in each project only what your role there allows. The
  agent calls `list_projects` and passes `projectId` (an id or the project's
  name) to project tools. The local server (`npx @mushi-mushi/mcp`) can skip
  that: with no `MUSHI_PROJECT_ID`, it uses the project connected to the git
  repo you opened. One server entry works for all your projects.
- To keep one connection on a single project, add `?project=<project-id>` to the
  server URL, for example `https://kensaur.us/mushi-mushi/hosted-mcp/?project=<project-id>`.
- A pinned connection, or one limited to picked projects, leaves out the
  organization-wide tools (portfolio, connectors, spend, accounts register).
- Cursor and VS Code follow the same flow when you add the hosted URL as a
  remote MCP server. Do **not** set an `Authorization` header if you want the
  login flow: a static header tells the client that OAuth isn't needed.

Use the `kensaur.us/mushi-mushi/hosted-mcp/` URL for the login flow. Clients
look for the OAuth metadata at the root of the server's host
(`/.well-known/oauth-protected-resource/…`), and only that host serves it; on
the `supabase.co` URL the lookup fails with an HTTP 404. With an API key
header (below), either URL works.

Self-hosted on your own `<ref>.supabase.co`? Point Claude Code at the
function's own metadata document with its `authServerMetadataUrl` override
(`npx mushi-mushi setup --ide claude` writes this for you):

```json
{
  "mcpServers": {
    "mushi": {
      "type": "http",
      "url": "https://<ref>.supabase.co/functions/v1/mcp",
      "oauth": {
        "authServerMetadataUrl": "https://<ref>.supabase.co/functions/v1/mcp/.well-known/oauth-authorization-server"
      }
    }
  }
}
```

## One-liner setup (recommended)

```bash
npx mushi-mushi setup --ide cursor
# or: npx mushi-mushi setup --ide claude
```

For Cursor and Claude Code this writes the **hosted MCP URL with OAuth login**
by default. No API key lands in your repo, the entry is safe to commit and
share with your team, and each teammate signs in from the IDE on first use.
Pass `--stdio` (or `--ci` in headless environments) for the previous local
subprocess entry with a key.

It reads CLI config at **`~/.config/mushi/config.json`**, or **`%APPDATA%\mushi\config.json`** on Windows ([full order](/sdks/cli#config-file); written by `mushi login`; legacy `~/.mushirc` auto-migrates on first load), detects the IDE config path, and writes the `mcpServers` block for you. Restart the IDE and ask the agent: **"list mushi tools"**.

## Claude Code plugin

One command installs the hosted MCP hookup, a `mushi-debugger` subagent
(report triage → fix context → implement → close the loop) and the seven
[Mushi Mushi skills](/sdks/skills):

```
/plugin marketplace add kensaurus/mushi-mushi
/plugin install mushi-debugger@mushi-mushi
```

Then: `/mcp` → pick `mushi` → sign in via the browser. Ask Claude to
"use mushi-debugger to fix the top report".

## Hosted MCP

The hosted server speaks Streamable HTTP at
`https://kensaur.us/mushi-mushi/hosted-mcp/`. The server card at
`https://kensaur.us/mushi-mushi/hosted-mcp/.well-known/mcp/server-card.json`
lists every tool for directory scanners.
It is also listed in Glama's directory: [Mushi Mushi on Glama](https://glama.ai/mcp/connectors/io.github.kensaurus/mushi-mushi).

  Run `npx mushi-mushi project create` on a brand-new machine to sign up,
  mint a project, and write `.env.local` + `.cursor/mcp.json` in one flow.

## Manual setup: Cursor

Add to `.cursor/mcp.json` in your repo root:

```json filename=".cursor/mcp.json"
{
  "mcpServers": {
    "mushi": {
      "command": "npx",
      "args": ["-y", "@mushi-mushi/mcp@^0.42"],
      "env": {
        "MUSHI_PROJECT_ID": "YOUR_PROJECT_ID",
        "MUSHI_API_KEY": "mushi_..."
      }
    }
  }
}
```

  
    This local setup is the one that needs a key. Mint it on **Manage apps →
    Generate API key** (preset **MCP read-only** or **MCP read + write**), or use
    **Connect → Add to Cursor**. The card that shows a new key once also offers a
    ready-made `.cursor/mcp.json` snippet. If you signed in through the browser
    (the three steps at the top), you need no key at all.
  

Self-hosting? Add one more line to `env`, pointing at your own server:
`"MUSHI_API_ENDPOINT": "https://<your-ref>.supabase.co/functions/v1/api"`.
On Mushi Mushi Cloud, leave it out.

## Manual setup: Claude Desktop

Asking from Claude rather than coding? Add Mushi Mushi as a custom connector
instead: no key, and it works in claude.ai and the mobile app too
([Use Mushi Mushi in Claude](/quickstart/claude)). The config below runs the
server on your computer with a key.

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`
(macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "mushi": {
      "command": "npx",
      "args": ["-y", "@mushi-mushi/mcp@^0.42"],
      "env": {
        "MUSHI_PROJECT_ID": "YOUR_PROJECT_ID",
        "MUSHI_API_KEY": "mushi_..."
      }
    }
  }
}
```

As above, add `MUSHI_API_ENDPOINT` only when you self-host.

## Hosted Streamable HTTP transport (no subprocess)

Skip the local subprocess: use the hosted MCP endpoint when you're
running OpenAI Agents SDK, ChatGPT Agent, CrewAI, or any remote orchestrator.
Headless orchestrators can't drive the browser OAuth flow, so this is the
one place a static API key header is the right tool:

```json filename=".cursor/mcp.json"
{
  "mcpServers": {
    "mushi-hosted": {
      "url": "https://kensaur.us/mushi-mushi/hosted-mcp/",
      "headers": {
        "X-Mushi-Api-Key": "mushi_…",
        "X-Mushi-Project-Id": "YOUR_PROJECT_ID"
      }
    }
  }
}
```

## Available tools

A new connection starts with 14 tools, the ones you need to go from "a user
reported a bug" to "fixed in my editor", and to set Mushi Mushi up in one prompt:

| Tool | What it does |
| --- | --- |
| `triage_next_steps` | What to fix first |
| `get_recent_reports` | The latest reports from your users |
| `search_reports` | Find reports by words ("checkout") |
| `get_report_detail` | One report: what the user saw, logs, screenshot, diagnosis |
| `get_fix_context` | The cause, the files to change and a ready fix prompt |
| `submit_fix_result` | Link the PR you opened for the fix |
| `transition_status` | Mark a report fixed, or dismiss a duplicate |
| `file_report` | File a report yourself (or a test one) |
| `diagnose_setup` | Why reports aren't arriving, and the next step |
| `setup_options` | What one setup plan may change, and how it is set now |
| `propose_setup` | Send one setup plan for you to approve in the console |
| `use_mushi` | Which tools to use for a task |
| `find_tools` | Search every other tool by keyword |
| `enable_toolset` | Turn on a group of tools (for example `qa` or `fixes`) |

The other tools stay off until you need them. Ask the agent to *"find the
Mushi tool for QA stories"*: it calls `find_tools`, then `enable_toolset`, and
your editor picks up the new tools without a restart. To start with more, set
`MUSHI_FEATURES` in the server's env block (for example `core,qa`, or `all`
for every tool). The full list is in [MCP tools](/sdks/mcp-tools).

  The MCP server speaks JSON-RPC 2.0 with `tools/call` semantics, and the
  agent surface is also discoverable via the
  [A2A Agent Card](/concepts/architecture#a2a-agent-card) at
  `/.well-known/agent-card.json` on the API.

## Cursor rules hook (optional)

After setup, run:

```bash
npx mushi-mushi setup --ide cursor --with-rules
```

This writes a `.cursorrules` file that tells Cursor to call `get_fix_context`
before writing a fix and `submit_fix_result` after. Download the template:
[cursor.cursorrules](/integrations/cursor.cursorrules)

## Troubleshooting
