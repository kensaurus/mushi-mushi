# Project ID & API keys

Source: https://kensaur.us/mushi-mushi/docs/concepts/credentials

---
title: Project ID & API keys
description: Where to find your Mushi Mushi project ID and API key, what the report:write and mcp scopes allow, the one mushi_ key format, and env var names per framework.
---

# Project ID & API keys

Mushi Mushi knows your app by two values: a **project ID** and an **API key**. `npx mushi-mushi` makes them for you and writes them to `.env.local`. In the console, **Manage apps** shows the project ID and makes new keys. A key is shown only once, when it is made.

The wizard makes two keys (passwords your tools use to talk to Mushi Mushi): an SDK key that can only send reports, which goes in your app, and a CLI key that can also read them, which stays on your computer and also works for the MCP tools in your editor.

The keys for OpenAI or Anthropic in the console's settings are something else: those are your own AI keys.

## API key scopes

You choose what a key may do when you make it. Use one key for your app and another for your editor. The key in your app can be read by anyone who opens it, so it should have `report:write` and nothing else.

| Scope | Used by | Can do |
| --- | --- | --- |
| **`report:write`** | Web/React/RN SDK, CI ingest | Submit bug reports, SDK heartbeat |
| **`mcp:read`** | Cursor (now Grok Build) MCP (read-only) | List reports, `get_fix_context`, lessons, docs search |
| **`mcp:write`** | Cursor MCP (full), the CLI | Everything in read + status changes, QA triggers. Not merges |
| **`fixes:dispatch`** | The CLI, MCP | Ask to start a fix agent (`dispatch_fix`, `mushi fix`). A person approves each one. On by default for `mcp:write` keys |
| **`fixes:merge`** | The CLI, MCP | Ask to merge a fix (`merge_fix`, `mushi fixes merge`). A person approves each one. Off until an owner turns it on per key |

See [Waiting for your OK](/admin/approvals).

  The MCP tools need no OpenAI or Anthropic key. They need an API key with an `mcp` scope.

## Project ID

A long code such as `542b34e0-…`. It is not a secret. You can copy it again at any time under **Manage apps**.

## API key

Every key looks the same: `mushi_` and 32 characters, for example `mushi_3f9a…`.
What differs is what it may do (the table above), and you cannot see that in the
key. So write down which is which when you store them. Keep `mcp` keys in your
editor and your CI, never in the app.

Never commit API keys. The CLI writes SDK keys to `.env.local`, CLI config to **`~/.config/mushi/config.json`** on macOS and Linux or **`%APPDATA%\mushi\config.json`** on Windows (`$XDG_CONFIG_HOME/mushi/config.json` on any platform when that variable is set; legacy `~/.mushirc` is auto-migrated on first load), and adds `.cursor/mcp.json` to `.gitignore` when wiring Cursor.

See [`examples/sdk.env.example`](https://github.com/kensaurus/mushi-mushi/blob/master/examples/sdk.env.example) for a copy-paste template.

## API endpoint

Default cloud endpoint (when unset):

```
https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api
```

With your own server, the app has to know its address too. Without it, the app sends its reports to the address above. The setup writes the address to your env file; some SDKs read it from there, the others need one line in your code:

| Stack | Setting | In your code |
| --- | --- | --- |
| Next.js | `NEXT_PUBLIC_MUSHI_API_ENDPOINT` | Nothing to add |
| Vite: React, Vue, Svelte, SvelteKit, Solid | `VITE_MUSHI_API_ENDPOINT` | Nothing to add |
| Angular | `apiEndpoint` in `src/environments/mushi.ts` | Nothing to add |
| Nuxt | `NUXT_PUBLIC_MUSHI_API_ENDPOINT` | `apiEndpoint: config.mushiApiEndpoint`, and `mushiApiEndpoint: ''` under `runtimeConfig.public` |
| Astro | `PUBLIC_MUSHI_API_ENDPOINT` | `apiEndpoint: import.meta.env.PUBLIC_MUSHI_API_ENDPOINT` |
| Create React App | `REACT_APP_MUSHI_API_ENDPOINT` | `apiEndpoint: process.env.REACT_APP_MUSHI_API_ENDPOINT` |
| Remix | `MUSHI_API_ENDPOINT` | Return it from the root loader, then `apiEndpoint: ENV.MUSHI_API_ENDPOINT` |
| Expo | `EXPO_PUBLIC_MUSHI_API_ENDPOINT` | `apiEndpoint={process.env.EXPO_PUBLIC_MUSHI_API_ENDPOINT}` |
| React Native | `MUSHI_API_ENDPOINT` | `apiEndpoint={process.env.MUSHI_API_ENDPOINT}` |
| Capacitor plugin | `VITE_MUSHI_API_ENDPOINT` | `endpoint: import.meta.env.VITE_MUSHI_API_ENDPOINT` |
| Node (Express, Fastify, Hono) | `MUSHI_API_ENDPOINT` | `apiEndpoint: process.env.MUSHI_API_ENDPOINT` |

From version 0.54.0 of the CLI, `npx mushi-mushi --endpoint <address>` and `mushi connect` print that line for your framework, and `mushi doctor` says when your app would still send to the hosted server.

The CLI and the MCP server read `MUSHI_API_ENDPOINT`.

The CLI, the MCP server and the VS Code extension send a key only to an `https://` endpoint, or to plain `http://` on the same machine (`localhost`, `127.0.0.1`, `[::1]`). For a self-host on another machine, put it behind HTTPS. A devcontainer or LAN setup that cannot use HTTPS can set `MUSHI_ALLOW_INSECURE_HTTP=1`: it allows plain `http://` to a private-network address only (`10/8`, `172.16/12`, `192.168/16`, `*.local`, `host.docker.internal`) and warns each time; a public host over plain `http://` is always refused.

## Environment variable names

`npx mushi-mushi` writes the right names for your framework. Add the same two where
your site is built (Vercel, Netlify), then redeploy.

| Your app | Project ID | API key |
| --- | --- | --- |
| Next.js | `NEXT_PUBLIC_MUSHI_PROJECT_ID` | `NEXT_PUBLIC_MUSHI_API_KEY` |
| Vite (React, Vue, Svelte, Capacitor) | `VITE_MUSHI_PROJECT_ID` | `VITE_MUSHI_API_KEY` |
| Nuxt | `NUXT_PUBLIC_MUSHI_PROJECT_ID` | `NUXT_PUBLIC_MUSHI_API_KEY` |
| Astro | `PUBLIC_MUSHI_PROJECT_ID` | `PUBLIC_MUSHI_API_KEY` |
| Create React App | `REACT_APP_MUSHI_PROJECT_ID` | `REACT_APP_MUSHI_API_KEY` |
| Expo | `EXPO_PUBLIC_MUSHI_PROJECT_ID` | `EXPO_PUBLIC_MUSHI_API_KEY` |
| Remix, React Native without Expo | `MUSHI_PROJECT_ID` | `MUSHI_API_KEY` |
| Node (Express, Fastify, Hono), CLI, MCP | `MUSHI_PROJECT_ID` | `MUSHI_API_KEY` |
| Angular | none: both values are in `src/environments/mushi.ts` ([how](/quickstart/angular)) | |

With your own server, add [its address](#api-endpoint) too.
