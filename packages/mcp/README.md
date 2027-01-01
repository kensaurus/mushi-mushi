# @mushi-mushi/mcp

> **The bug button for apps built with AI.**

[![Add to Cursor](https://img.shields.io/badge/Add%20to-Cursor-0098FF)](https://kensaur.us/mushi-mushi/docs/connect)
[![Add to VS Code](https://img.shields.io/badge/Add%20to-VS%20Code-007ACC?logo=visualstudiocode&logoColor=white)](https://kensaur.us/mushi-mushi/docs/connect)
[![Sample diagnosis, no signup](https://img.shields.io/badge/Sample%20diagnosis-no%20signup-E34234)](https://kensaur.us/mushi-mushi/docs/demo/diagnosis)
[![npm](https://img.shields.io/npm/v/@mushi-mushi/mcp?color=cb3837)](https://www.npmjs.com/package/@mushi-mushi/mcp)

The [Model Context Protocol](https://modelcontextprotocol.io/) server for [Mushi Mushi](https://github.com/kensaurus/mushi-mushi). It lets Cursor, Claude Code, VS Code or any MCP client read your app's bug reports, get a plain-English diagnosis with a fix to start from, and dispatch or merge fixes. Your editor's own model does the work, so reading reports and fixing them in your editor needs no second AI key. Handing a fix to an agent with `dispatch_fix` is different: it runs the app's fix agent, which on hosted Mushi Mushi is the built-in fixer by default (no key of your own needed); Cursor's agents need your Cursor key, or run on your computer with the Mushi Mushi worker.

Docs: [MCP guide](https://kensaur.us/mushi-mushi/docs/sdks/mcp) · [tool reference](https://kensaur.us/mushi-mushi/docs/sdks/mcp-tools)

```mermaid
flowchart LR
    A["Bug reports<br/>in Mushi Mushi"] --> B["This MCP server"] --> C["Your editor<br/>'what's broken in prod?'"] --> D["Fix: you, or a<br/>draft PR from an agent"]
```

## Quick start

```bash
npx mushi-mushi setup --ide cursor   # or: claude, continue, zed
```

Restart the editor and ask *"what's broken in prod?"*. For Cursor and Claude, `setup` writes the hosted server entry: the editor opens a browser sign-in on first use, and no API key is stored on disk. Pass `--stdio` for a local server, or `--with-rules` to also write the lesson-library rules file. You can also use the one-click **Add to Cursor** button on the [connect page](https://kensaur.us/mushi-mushi/docs/connect).

### Manual setup (any MCP client)

```json
{
  "mcpServers": {
    "mushi-mushi": {
      "command": "npx",
      "args": ["-y", "@mushi-mushi/mcp@^0.44"],
      "env": {
        "MUSHI_API_KEY": "mushi_xxxxxxxxxxxxxxxxxxxx",
        "MUSHI_PROJECT_ID": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
      }
    }
  }
}
```

| Variable | Where to find it |
| --- | --- |
| `MUSHI_API_KEY` | Console → **Connect** or **Editor agents**: mint an `mcp:read` or `mcp:write` key. Not the SDK key from Set up → Make an app key, and not an AI key from Settings. If this is the SDK key after all, the server uses the key `npx mushi-mushi login` saved, when that one can read the same app, and says so in its log |
| `MUSHI_PROJECT_ID` | Console → **Manage apps** → the UUID under your app's name |
| `MUSHI_API_ENDPOINT` | Optional. Only for self-hosting, e.g. `http://localhost:54321/functions/v1/api`. Set `MUSHI_API_KEY` with it: a key saved by `npx mushi-mushi login` is used only for the server it was saved for |
| `MUSHI_FEATURES` | Optional. Tool groups to expose (see below) |
| `MUSHI_ALLOW_INSECURE_HTTP` | Optional. `1` allows plain `http://` to a private-network address (devcontainer or LAN self-host), with a warning. A public host over `http://` is always refused |
| `MUSHI_STORAGE_ORIGIN` | Optional. Self-hosting with storage on its own https domain: signed screenshot and upload links there stay whole in tool results. One https origin |

Claude Desktop does not expand `${VAR}` references in this file; Cursor and VS Code expand `${env:MUSHI_API_KEY}` and Claude Code expands `${MUSHI_API_KEY}`. Keep the key out of any `mcp.json` you commit.

## What your editor gets

| Start here | What it does |
| --- | --- |
| `triage_next_steps` | What needs attention right now, from the live queue |
| `get_fix_context` | One brief for a report: root cause, repro, the smallest set of files |
| `triage_issue` | Everything about one report: evidence, similar bugs, blast radius, logs, next actions |
| `dispatch_fix` / `merge_fix` | Have an agent open a draft PR, then merge it and close the report |
| `diagnose_setup` | Explains a broken install and the one next step |
| `search_mushi_docs` | Answers setup and API questions from the docs |

The full catalog has 162 tools, plus 8 resources (`project://dashboard`, `project://stats`, …) and 6 prompts (`summarize_report_for_fix`, `triage_next_steps`, …). Every tool carries read-only and destructive hints, so your editor can ask before it changes anything. Full list: [MCP tool reference](https://kensaur.us/mushi-mushi/docs/sdks/mcp-tools).

**Tool groups.** New installs get the `core` preset: a dozen tools for the "a user reported a bug, fix it in my editor" loop, including `find_tools`, which searches the rest, and `enable_toolset`, which turns a group on mid-session (`src/feature-groups.ts`, `DEFAULT_FEATURE_GROUPS`). Choose groups yourself with `MUSHI_FEATURES=triage,qa,codebase` (stdio) or `?features=…` on the hosted URL, or everything with `all`. Groups: `triage`, `fixes`, `inventory`, `setup`, `qa`, `skills`, `rewards`, `admin`, `audit`, `docs`, `usage`, `codebase`. Presets: `core` (the default), `vibe` (about a dozen tools for chat builders such as Lovable), `chat` (read-only investigation for chat assistants) and `probe` (adds the run-now checks, each a write the assistant asks you to confirm). Before 2026-11-30 the default was `triage,fixes,inventory,setup,docs`; name those groups to keep that surface. Add `?read_only=1` to the hosted URL to hide every write tool.

## Keys and safety

| Scope | Can do | Give it to |
| --- | --- | --- |
| `report:write` | Send reports only. No admin access | Your app's SDK. Never an MCP client |
| `mcp:read` | Every read tool and resource | Most agent loops |
| `mcp:write` | Reads plus `transition_status` and other changes | Agents that should act on bugs |
| `fixes:dispatch` | Ask to start a fix agent (`dispatch_fix`) | Agents that start fixes |
| `fixes:merge` | Ask to merge a fix's PR (`merge_fix`). Not included in `mcp:write` | Agents that may propose merges |

**A person approves every merge and fix an agent asks for.** With a key, `merge_fix` and `dispatch_fix` answer `approval_required` with a console link, and nothing runs until someone on the project approves it under *Waiting for your OK*; `get_approval` tells the agent what happened. On the hosted server, a client that supports MCP elicitation asks you in place instead. Mushi still checks CI and the AI review on the latest commit before any merge, and only a project owner or admin in the console can merge past a failed check. A project owner turns the `fixes:*` scopes on per key in the console (Manage apps → your app → Keys).

A key without the needed scope gets a clear `INSUFFICIENT_SCOPE` error, never a silent failure. Your SDK key ships in your app's bundle, so it must never carry `mcp:write`; the console mints MCP keys separately. Never use a Supabase service-role key. If a laptop is lost, rotate the key in the console.

## Troubleshooting

- **No tools showing?** Check the MCP panel for a green dot, then fully restart the editor after any config change.
- **Keep one config.** Put the Mushi Mushi entry in your global `~/.cursor/mcp.json` only; a second copy in a project file can cause connection storms.
- **Windows paths** in JSON need forward slashes (`C:/Users/...`) or escaped backslashes.
- **Still stuck?** Ask your editor to run `diagnose_setup`, or run `npx mushi-mushi doctor --mcp`.

## Programmatic use

| Import | Exports |
| --- | --- |
| `@mushi-mushi/mcp/server` | `createMushiServer()` for a custom host |
| `@mushi-mushi/mcp/catalog` | `TOOL_CATALOG`, scopes and tool specs |
| `@mushi-mushi/mcp/feature-groups` | Feature-group filtering |
| `@mushi-mushi/mcp/clients` | The supported editors and how each one installs |
| `@mushi-mushi/mcp/branding` | Icons and server metadata |

## Learn more

[MCP guide](https://kensaur.us/mushi-mushi/docs/sdks/mcp) · [MCP quickstart](https://kensaur.us/mushi-mushi/docs/quickstart/mcp) · [The incident loop](https://kensaur.us/mushi-mushi/docs/quickstart/incident-loop) · [How agent fixes work](https://kensaur.us/mushi-mushi/docs/concepts/fix-orchestrator) · [Sample diagnosis](https://kensaur.us/mushi-mushi/docs/demo/diagnosis)

## License

MIT
