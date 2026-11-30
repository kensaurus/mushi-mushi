# GTM distribution — MCP / CLI / marketplace runbook

**Audience:** Maintainers shipping `@mushi-mushi/mcp` releases and keeping directory
listings accurate.

**Goal:** Cold discovery for the MCP-first install path
(`npx mushi-mushi setup --ide cursor`). Every public surface should say the same
thing and point to the same install flow.

**Related docs:**

| Doc | Use when |
| --- | --- |
| [`STOREFRONTS.md`](./STOREFRONTS.md) | One-time polish on README / npm / GitHub chrome |
| [`../marketplace/cursor-submission-checklist.md`](../marketplace/cursor-submission-checklist.md) | Submitting the Cursor Marketplace plugin |
| [`../marketplace/vscode-extension-publishing.md`](../marketplace/vscode-extension-publishing.md) | Publishing the VS Code / Open VSX extension |
| [`../operators/reporter-comms-and-mcp-setup.md`](../operators/reporter-comms-and-mcp-setup.md) | Org-scoped MCP keys + reporter two-way comms |

---

## What shipped (Jun 2026)

| Surface | Artifact | Status |
| --- | --- | --- |
| **Official MCP registry** | `packages/mcp/server.json` + CI publish | ✅ Live as `io.github.kensaurus/mushi-mushi` |
| **Glama** | `glama.json`, root `Dockerfile`, release **v0.1.0** | ✅ Claimed, installable — [listing](https://glama.ai/mcp/servers/kensaurus/mushi-mushi) |
| **Connect landing** | `apps/docs/app/connect/page.tsx` | ✅ Public `/connect` with optional keyless demo |
| **Install badges** | Root `README.md`, `packages/mcp/README.md` | ✅ Point to `https://kensaur.us/mushi-mushi/docs/connect` |
| **cursor.directory** | Root [`.mcp.json`](../../.mcp.json) | ✅ Auto-detect manifest committed — submit repo URL |
| **VS Code extension** | `packages/vscode-extension/` | ⏸️ **Deferred (2026-09-21)** — never published, and not mentioned on Show HN. See [VS Code extension](#vs-code-extension) for why and what unblocks it |
| **Cursor Marketplace plugin** | `packages/cursor-plugin/` | 📬 Publisher application submitted 2026-09-22 as `mushi-mushi` for `https://github.com/kensaurus/mushi-mushi`. Cursor reviews manually. This branch's `packages/cursor-plugin/mcp.json` uses the hosted Supabase URL. `master` still has `your-project.supabase.co` until this lands. |
| **npm keywords** | All primary `@mushi-mushi/*` packages | ✅ Aligned to MCP / vibe-coder discovery terms |

| **PulseMCP** | Auto-index from official registry | ⏸️ Listed ([pulsemcp.com/servers/kensaurus-mushi-mushi](https://www.pulsemcp.com/servers/kensaurus-mushi-mushi)) with a stale description. Submissions and listing edits are paused (page dated 2026-09-03); it re-syncs from the official registry when it reopens. Checked 2026-11-11. |
| **awesome-mcp-servers** | PR [#8625](https://github.com/punkpeye/awesome-mcp-servers/pull/8625) | ✅ Merged 2026-07-22 |
| **awesome-remote-mcp-servers** | PR [#431](https://github.com/jaw9c/awesome-remote-mcp-servers/pull/431) (supersedes closed #428) | 📬 Still open. Nudged once on 2026-09-22 ([comment](https://github.com/jaw9c/awesome-remote-mcp-servers/pull/431#issuecomment-5775955307)). Do not bump again. |
| **cursor.directory** | Repo already registered | ✅ Duplicate on re-submit confirms live listing |
| **mcp.so** | Web submit at `/submit` | ✅ Live — [mcp.so/server/mushi-mushi](https://mcp.so/server/mushi-mushi). Description + Overview + Server Config on canonical URLs — see [`mcp-so-listing.md`](./mcp-so-listing.md) |
| **smithery.ai** | `kensaurus/mushi-mushi` | ❌ **Gone (checked 2026-11-11).** Both `smithery.ai/server/kensaurus/mushi-mushi` and `/servers/...` return 404. Smithery joined Arcade (2026-08-05) and shut down its proxy, accounts, API and CLI on 2026-10-31; it remains only a curated public registry ([smithery.ai/future](https://www.smithery.ai/future)). Not a channel any more; do not republish. See [`launch-2026-11/submissions/08-mcp-directories-refresh.md`](./launch-2026-11/submissions/08-mcp-directories-refresh.md). |
| **Wellknown** | Crawled record [`mushi-mushi-mcp`](https://wellknown.network/agents/mushi-mushi-mcp) | ✅ Claimed 2026-09-22 as GitHub `kensaurus`. Probes are unauthenticated `initialize` against the registry remote in `packages/mcp/server.json`; HTTP 401 counts as answered and the tool surface is not measured. The MCP server is `@mushi-mushi/mcp`. `@mushi-mushi/mcp-ci` is the GitHub Action, not the server. Do not mint a `MUSHI_API_KEY` for the prober. |

Paste fields for remaining manual surfaces: [`STOREFRONTS.md` §7](./STOREFRONTS.md#7-mcp-registry--directory-listings-diagnoses-era).
Canonical hosts: [`canonical-urls.md`](./canonical-urls.md) — **do not** use `api.mushimushi.dev` or `docs.mushimushi.dev` in listings until DNS is verified (503 as of Jun 2026).

---

## Canonical listing fields (paste verbatim)

Keep every directory identical. Drift confuses search and hurts Glama coherence
scores. Full URL table: [`canonical-urls.md`](./canonical-urls.md).

| Field | Value |
| --- | --- |
| Name | `Mushi Mushi` |
| Registry name | `io.github.kensaurus/mushi-mushi` |
| npm install | `npx -y @mushi-mushi/mcp@latest` |
| Setup wizard | `npx mushi-mushi setup --ide cursor` |
| Hosted HTTP MCP (direct) | `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/mcp?features=triage,fixes,inventory,setup,docs` |
| Hosted MCP (directories, OAuth sign-in) | `https://kensaur.us/mushi-mushi/hosted-mcp/` |
| API endpoint (`MUSHI_API_ENDPOINT`) | `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api` |
| Repo | `https://github.com/kensaurus/mushi-mushi` |
| Homepage | `https://kensaur.us/mushi-mushi` |
| Connect | `https://kensaur.us/mushi-mushi/docs/connect` |
| Docs / MCP quickstart | `https://kensaur.us/mushi-mushi/docs/quickstart/mcp` |
| License | MIT (SDK) · AGPLv3 (server) |
| One-liner | *The bug button for apps built with AI. A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source.* (`MUSHI_TAGLINE_V2.sentence`, ADR 0075) |

> **Registry `description` cap:** `packages/mcp/server.json` `description` must
> stay ≤ **100 characters** or `mcp-publisher` returns HTTP 422.

---

## Architecture — how the pieces connect

```mermaid
flowchart TB
  subgraph repo [mushi-mushi repo]
    SJ[packages/mcp/server.json]
    GJ[glama.json]
    DF[Dockerfile]
    MCPJ[.mcp.json]
    PKG[@mushi-mushi/mcp on npm]
  end

  subgraph registries [Discovery surfaces]
    OFF[registry.modelcontextprotocol.io]
    GL[glama.ai]
    CD[cursor.directory]
    CON[kensaur.us/mushi-mushi/docs/connect]
  end

  PKG --> SJ
  SJ -->|release.yml + publish-mcp-registry.yml| OFF
  OFF -->|auto-index| GL
  GJ --> GL
  DF -->|Glama build test| GL
  MCPJ --> CD
  CON -->|deeplinks from clients.ts| Cursor
  CON -->|deeplinks from clients.ts| VSCode
```

**Install paths visitors can take:**

1. **One-click Connect** — `https://kensaur.us/mushi-mushi/docs/connect` (minted key in
   console) or admin **Connect & Update** at `https://kensaur.us/mushi-mushi/admin`.
2. **Setup wizard** — `npx mushi-mushi setup --ide cursor|claude|vscode`.
3. **npm stdio** — `npx -y @mushi-mushi/mcp@latest` + three env vars.
4. **Hosted HTTP** — Streamable MCP at `dxptnwrhwsqckaftyymj.supabase.co/functions/v1/mcp`.
5. **Glama workspace install** — after a Glama release exists (see below).

**Never hand-author deeplinks.** Per-install `cursor://…` and `vscode:mcp/install?…`
URLs embed base64 config (API key + project). Build them only via
[`packages/mcp/src/clients.ts`](../../packages/mcp/src/clients.ts) — the Connect
page and admin console consume the same helpers.

---

## Official MCP registry

### Files

| File | Role |
| --- | --- |
| [`packages/mcp/server.json`](../../packages/mcp/server.json) | Registry manifest (schema `2025-12-11`): name, description, npm package, env vars, hosted remote, icons |
| [`scripts/sync-server-json-version.mjs`](../../scripts/sync-server-json-version.mjs) | Syncs manifest version with `packages/mcp/package.json` before publish |

### Publish paths

1. **Automatic** — `.github/workflows/release.yml` runs `mcp-publisher publish`
   when `@mushi-mushi/mcp` ships to npm (uses GitHub OIDC; no extra secret).
2. **Manual** — GitHub Actions → **Publish MCP Registry**
   (`.github/workflows/publish-mcp-registry.yml`). Use after a metadata-only fix
   or if the release step silently failed (`continue-on-error` on the release job).

### Verify

```bash
curl -fsS "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.kensaurus/mushi-mushi" \
  | grep -q "io.github.kensaurus/mushi-mushi" && echo OK
```

### On each `@mushi-mushi/mcp` release

1. Bump `packages/mcp/package.json` version (Changesets).
2. Ensure `server.json` description still ≤ 100 chars.
3. Merge + run release workflow — registry publish follows npm automatically.
4. If registry record lags, dispatch **Publish MCP Registry** manually.

---

## Glama

Glama auto-indexes from the official MCP registry but **installability** requires
a maintainer-claimed server with a successful **Glama release** (Docker build +
tool introspection).

### Repo files

| File | Role |
| --- | --- |
| [`glama.json`](../../glama.json) | Maintainer claim (`maintainers: ["kensaurus"]`), tool name + description list for schema page |
| [`Dockerfile`](../../Dockerfile) | Reference introspection image (npm global install); Glama's web UI generates its own Dockerfile from admin settings |

### Current release (Jun 2026)

- **Version:** `0.1.0` (latest)
- **Listing:** https://glama.ai/mcp/servers/kensaurus/mushi-mushi
- **Install:** enabled (`Deploy Mushi-Mushi` dialog)
- **Schema:** env vars + 70+ tool descriptions from release introspection
- **Score:** ~67% at launch; Server Coherence + TDQS populate after Glama's background job

### Glama Dockerfile admin settings (lean npm path)

These values were validated with a **42s successful build test**. Re-enter them
if Glama admin config is reset:

| Field | Value |
| --- | --- |
| Base image | `debian:bookworm-slim` (or `debian:trixie-slim`) |
| Build steps | `["npm install -g @mushi-mushi/mcp@latest"]` |
| CMD arguments | `["mcp-proxy", "--", "mushi-mcp"]` |
| Env (introspection) | `MUSHI_API_KEY`, `MUSHI_PROJECT_ID`, `MUSHI_API_ENDPOINT` — placeholders OK for sandbox |

The root `Dockerfile` documents the same offline-placeholder pattern for local
smoke tests.

### Create or refresh a Glama release

1. Sign in to Glama with the GitHub account that owns `kensaurus/mushi-mushi`.
2. Open **Admin → Dockerfile** on the server page.
3. Confirm build steps + CMD match the table above.
4. Click **Build & Release** — a passing build creates the release automatically
   (no separate “create release” form; the releases page shows `0.1.0` after success).
5. Confirm on **Admin → Releases** and that **Install Server** is enabled on the overview.

### Update tool descriptions on Glama

Edit [`glama.json`](../../glama.json) `tools[]` descriptions, commit to `master`,
then cut a new Glama release (step 4 above). Glama reads maintainers from
`glama.json` for ownership verification.

---

## cursor.directory

Root [`.mcp.json`](../../.mcp.json) is a **secret-free** Open Plugins manifest:

- `mushi` — hosted Streamable HTTP with `${MUSHI_API_KEY}` placeholders
- `mushi-stdio` — `npx -y @mushi-mushi/mcp@latest` stdio transport

**Submit:** https://cursor.directory/plugins/new → paste
`https://github.com/kensaurus/mushi-mushi` → confirm auto-detected servers → publish.

Also ships `packages/cursor-plugin/` rules, skills, and commands for the Cursor
Marketplace bundle (separate submission — see marketplace checklist).

---

## Public Connect page + keyless demo

| Surface | Path |
| --- | --- |
| Public Connect | `apps/docs/app/connect/page.tsx` → `https://kensaur.us/mushi-mushi/docs/connect` |
| Admin Connect | `apps/admin` ConnectStudio → `https://kensaur.us/mushi-mushi/admin` |
| Shared client registry | `packages/mcp/src/clients.ts` (`MCP_CLIENTS`, deeplink encoders) |

### Keyless “Try the demo” (optional)

Set build-time vars in `apps/docs/.env.example` so `/connect` installs against a
seeded read-only project without signup:

```bash
NEXT_PUBLIC_MUSHI_DEMO_API_KEY=...      # mcp:read only
NEXT_PUBLIC_MUSHI_DEMO_API_ENDPOINT=...
NEXT_PUBLIC_MUSHI_DEMO_MCP_HTTP=...
NEXT_PUBLIC_MUSHI_DEMO_PROJECT_ID=...
NEXT_PUBLIC_MUSHI_DEMO_PROJECT_NAME=mushi-demo
```

Seed synthetic reports with `node scripts/marketing/seed-demo.mjs`. The demo key is
**public by design** — bound to synthetic data only, `?read_only=1`, safe feature
subset `['triage', 'docs']`.

When vars are unset, `/connect` shows placeholder keys + “Sign in to mint” CTA
(unchanged fallback).

---

## VS Code extension

> **Deferred (2026-09-21).** The extension is not published and is not a launch
> channel. Reasons: its default hosted MCP URL
> (`packages/vscode-extension/src/extension.ts`) is the one whose OAuth
> discovery currently fails, so publishing now would ship that failure; its
> version (0.17.0) trails `@mushi-mushi/mcp`; and neither `VSCE_PAT` nor
> `OVSX_PAT` exists. VS Code users are not blocked: picking **VS Code** on
> `/connect` opens a one-click install dialog that adds the MCP server through
> VS Code's built-in MCP support, with no extension. Un-defer once hosted MCP sign-in works end to end:
> point the default at the canonical URL, sync the version to the mcp package,
> drop `private: true`, add both tokens, then run the workflow below.

Package: [`packages/vscode-extension/`](../../packages/vscode-extension/).

Registers an MCP server definition provider; stdio default runs
`npx -y @mushi-mushi/mcp@latest`. Includes **Use the read-only demo** command.

Publishing to VS Code Marketplace + Open VSX is documented in
[`../marketplace/vscode-extension-publishing.md`](../marketplace/vscode-extension-publishing.md).
Wired as [`publish-vscode-extension.yml`](../../.github/workflows/publish-vscode-extension.yml)
(`gh workflow run "Publish VS Code Extension" --ref master`). It packages the
.vsix and uploads it as an artifact every run, then publishes to each
marketplace only when that marketplace token is present, so it is safe to run
before the secrets exist. **The extension has never been published to either
marketplace** — add `VSCE_PAT` and `OVSX_PAT` as repo secrets to go live.

---

## Cursor Marketplace plugin

Bundle: [`packages/cursor-plugin/`](../../packages/cursor-plugin/) (`plugin.json`,
`mcp.json`, skills, rules, commands).

Follow [`../marketplace/cursor-submission-checklist.md`](../marketplace/cursor-submission-checklist.md)
before submitting to cursor.sh/marketplace.

---

## Smithery (removed 2026-11-11)

Smithery is no longer a distribution surface. It joined Arcade on 2026-08-05
([announcement](https://www.arcade.dev/blog/smithery-joins-arcade/)) and on
2026-10-31 shut down "Server URLs on run.tools and server.smithery.ai; Smithery
API, Connect, and Toolbox; Smithery accounts and API keys; The Smithery CLI and
SDKs" ([smithery.ai/future](https://www.smithery.ai/future)). Our listing returns
404 (checked 2026-11-11). The publish steps that used to live here are in git
history; `smithery.yaml`, `smithery-config-schema.json` and
`smithery-external-publish.json` were removed on 2026-11-14. The hosted-MCP auth surfaces they relied on (RFC 9728 PRM, RFC 8414
metadata, `401` + `WWW-Authenticate`) still serve every other OAuth client;
verify them with `node scripts/verify-hosted-mcp.mjs`.

---

## Release checklist (maintainers)

Run on every `@mushi-mushi/mcp` version bump:

- [ ] npm publish succeeded (`@mushi-mushi/mcp@<version>` on registry.npmjs.org)
- [ ] Official MCP registry record shows new version
  (`curl` verify above, or Actions log)
- [ ] Glama **Build & Release** if tool catalog or env schema changed materially
- [ ] `glama.json` tool list matches `packages/mcp/src/catalog.ts` (72 tools)
- [ ] `node scripts/check-mcp-catalog-sync.mjs` — 0 drift
- [ ] Connect page + README badges still point to `/connect`
- [ ] VS Code extension version bumped to match (only once the extension is un-deferred)
- [ ] cursor.directory listing still accurate (`.mcp.json` diff review)

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Glama “cannot be installed” | No Glama release | Dockerfile admin → **Build & Release** |
| Glama schema “no description” | No release introspection yet | Successful release + wait for Glama job |
| Registry publish 422 | `server.json` description > 100 chars | Shorten description, re-run publish workflow |
| Registry empty after release | Silent failure in release.yml | Dispatch **Publish MCP Registry** manually |
| cursor.directory missing servers | `.mcp.json` not at repo root | Confirm file on `master`, re-submit repo URL |
| Deeplink install wrong project | Hand-authored config | Use Connect page or `npx mushi-mushi setup --ide` |

---

## See also

- [`packages/mcp/README.md`](../../packages/mcp/README.md) — full MCP tool catalog and env reference
- [`apps/docs/content/quickstart/mcp.mdx`](../../apps/docs/content/quickstart/mcp.mdx) — public quickstart
- [`apps/docs/content/quickstart/incident-loop.mdx`](../../apps/docs/content/quickstart/incident-loop.mdx) — vibe-coder incident loop narrative
