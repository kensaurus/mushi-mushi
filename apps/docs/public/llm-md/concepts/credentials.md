# Project ID & API keys

Source: https://kensaur.us/mushi-mushi/docs/concepts/credentials

---
title: Project ID & API keys
description: Where to find your Mushi Mushi project ID and API key, what the report:write and mcp scopes allow, the one mushi_ key format, and env var names per framework.
---

# Project ID & API keys

Every SDK, CLI, and MCP call needs a **project ID** plus an **API key**. Both appear after you **create a project** on **Setup → Verify** (API key) or **Manage apps** (Project ID chip) — not under Settings (BYOK keys are for your own LLM providers).

## API key scopes

Keys are scoped at mint time. Use separate keys for SDK ingest vs IDE/MCP — never give your app's `report:write` key `mcp:write`.

| Scope | Used by | Can do |
| --- | --- | --- |
| **`report:write`** | Web/React/RN SDK, CI ingest | Submit bug reports, SDK heartbeat |
| **`mcp:read`** | Cursor MCP (read-only) | List reports, `get_fix_context`, lessons, docs search |
| **`mcp:write`** | Cursor MCP (full), the CLI | Everything in read + status changes, QA triggers. Not merges |
| **`fixes:dispatch`** | The CLI, MCP | Ask to start a fix agent (`dispatch_fix`, `mushi fix`). A person approves each one. On by default for `mcp:write` keys |
| **`fixes:merge`** | The CLI, MCP | Ask to merge a fix (`merge_fix`, `mushi fixes merge`). A person approves each one. Off until an owner turns it on per key |

See [Waiting for your OK](/admin/approvals).

  MCP brings its own intelligence — you do **not** need a separate OpenAI or Anthropic key for Mushi Mushi MCP tools. You still need a Mushi Mushi project + MCP-scoped API key.

## Project ID

Your project identifier is a **UUID** assigned at create time:

| Format | Example | Where you see it |
| --- | --- | --- |
| **UUID** | `542b34e0-…` | Success panel + Manage apps chip — copy immediately after **Create** |
| **`proj_…` (future)** | `proj_myapp_prod` | Reserved short-form; CLI accepts either shape |

Use the UUID from the success panel for `mushi init --project-id` and SDK env vars.

## API key

Secret used to authenticate ingest and admin API calls. Every key has the same
format, whichever surface uses it: `mushi_` followed by 32 hex characters
(for example `mushi_3f9a…`). The console, the CLI and the MCP sign-in all mint
this one format; if an older guide shows a different prefix, read it as
`mushi_…`.

| Format | Used by | What tells keys apart |
| --- | --- | --- |
| `mushi_…` | Web, React, React Native, Capacitor, native SDKs, Node, CLI, MCP | The **scopes** chosen at mint time (table above), not the prefix |

The SDK key and the MCP key look identical, so label them when you store them.
An app bundle (web, React Native, Capacitor, native) should carry a
`report:write`-only key; keep `mcp:*` keys in your editor and CI.

Never commit API keys. The CLI writes SDK keys to `.env.local`, CLI config to **`~/.config/mushi/config.json`** on macOS and Linux or **`%APPDATA%\mushi\config.json`** on Windows (`$XDG_CONFIG_HOME/mushi/config.json` on any platform when that variable is set; legacy `~/.mushirc` is auto-migrated on first load), and adds `.cursor/mcp.json` to `.gitignore` when wiring Cursor.

See [`examples/sdk.env.example`](https://github.com/kensaurus/mushi-mushi/blob/master/examples/sdk.env.example) for a copy-paste template.

## API endpoint

Default cloud endpoint (when unset):

```
https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api
```

Self-hosted and staging installs override via `apiEndpoint` / `MUSHI_API_ENDPOINT`. The CLI also accepts `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api` as an alias.

The CLI, the MCP server and the VS Code extension send a key only to an `https://` endpoint, or to plain `http://` on the same machine (`localhost`, `127.0.0.1`, `[::1]`). For a self-host on another machine, put it behind HTTPS. A devcontainer or LAN setup that cannot use HTTPS can set `MUSHI_ALLOW_INSECURE_HTTP=1`: it allows plain `http://` to a private-network address only (`10/8`, `172.16/12`, `192.168/16`, `*.local`, `host.docker.internal`) and warns each time; a public host over plain `http://` is always refused.

## Environment variable names

| Stack | Project ID | API key |
| --- | --- | --- |
| Vite / Vue / Svelte / Angular / RN | `VITE_MUSHI_PROJECT_ID` | `VITE_MUSHI_API_KEY` |
| Next.js | `NEXT_PUBLIC_MUSHI_PROJECT_ID` | `NEXT_PUBLIC_MUSHI_API_KEY` |
| Nuxt | `NUXT_PUBLIC_MUSHI_PROJECT_ID` | `NUXT_PUBLIC_MUSHI_API_KEY` |
| Node (Express / Fastify / Hono) | `MUSHI_PROJECT_ID` | `MUSHI_API_KEY` |
| CLI / MCP | `MUSHI_PROJECT_ID` | `MUSHI_API_KEY` |

Run `npx mushi-mushi` to auto-detect your framework and write the correct prefix.
