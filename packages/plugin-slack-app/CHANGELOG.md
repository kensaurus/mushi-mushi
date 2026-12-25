# @mushi-mushi/plugin-slack-app

## 0.2.16

### Patch Changes

- 8c411d2: A pull request that Mushi Mushi writes shows a picture found in a report or in a model's answer as words, for example "[Picture not shown: a chart]". The Slack app no longer adds link previews under its messages.
- Updated dependencies [9b16f0a]
  - @mushi-mushi/plugin-sdk@0.9.5

## 0.2.15

### Patch Changes

- fa57067: The hosted console now has its own address, `https://mushi.kensaur.us`. Links, sign-in pages and default console URLs point there. The CLI reads a saved `https://kensaur.us/mushi-mushi/admin` console URL as the new address, and the old address forwards to the same page.
- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [366fe80]
  - @mushi-mushi/plugin-sdk@0.9.4

## 0.2.14

### Patch Changes

- f318574: npm descriptions and READMEs now say who each package is for. To add Mushi Mushi to an app, install `mushi-mushi`; the integration and tooling packages say when you need them, and the SDK READMEs show the matching `mushi-mushi/<framework>` import. No code changes.
- Updated dependencies [f318574]
  - @mushi-mushi/plugin-sdk@0.9.3

## 0.2.13

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/plugin-sdk@0.9.2

## 0.2.12

### Patch Changes

- 271abb8: Each plugin's npm page now says up front whether you need it: most of these integrations are built into Mushi Cloud, and the package is for a self-hosted Mushi or a custom server. Environment variables, commands and event names in the setup steps match the source.
- Updated dependencies [271abb8]
  - @mushi-mushi/plugin-sdk@0.9.1

## 0.2.11

### Patch Changes

- 8378a94: - The README and package description no longer call this the full bidirectional app: card buttons are handled by the hosted backend, and standalone `handleSlackInteraction` only verifies and acknowledges a click.

## 0.2.10

### Patch Changes

- 5ad0800: The Slack app manifest now lists `/mushi reply <id> <message>`. On hosted Mushi it answers the person who reported the bug, through the same path as the card's "Reply to reporter" button: they see the message word for word in your app, and get an email or push only if they opted in.

## 0.2.9

### Patch Changes

- Updated dependencies [f48d15b]
  - @mushi-mushi/plugin-sdk@0.9.0

## 0.2.8

### Patch Changes

- f5e94ce: npm metadata. The author link on the npm page now points at an account that exists: the maintainer's GitHub profile, instead of a Bluesky handle that was never registered. The Node floor is `>=20.19.0`, the same as `@mushi-mushi/core`. The `funding` field is gone, because it pointed at a GitHub Sponsors page that is not enabled and `npm fund` listed a dead link.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/plugin-sdk@0.8.1

## 0.2.7

### Patch Changes

- 4af54f0: Broaden npm keywords on the packages that had the thinnest discovery surface.

  The flagship packages carry 18–32 keywords; these twelve carried 4–9, which is
  what npm ranks package search on. Each now also carries the tail the
  well-indexed plugins already use (`bug-reporting`, `integration`) plus the
  category terms a reader would actually search for — `error-monitoring` and
  `crash-reporting` on the crash plugins, `chatops` and `alerting` on the chat
  plugins, `issue-tracker` and `issue-sync` on the tracker plugins.

  Metadata only; no runtime change. Keywords reach npm only on publish, so this
  needs a release to take effect.

- Updated dependencies [4af54f0]
  - @mushi-mushi/plugin-sdk@0.8.0

## 0.2.6

### Patch Changes

- ae878a1: Redesign the `report.classified` Slack notification for clearer triage at a glance.
  - Severity-led header (`🔴 High bug report`) instead of a category-led one.
  - Report summary rendered as a blockquote, with a graceful `_No summary provided_` fallback.
  - Two-column field grid for **Severity**, **Type**, **AI confidence**, and **Tags** (when present).
  - Clearer action labels: **Open in Console** and a **Dispatch auto-fix?** confirmation.
  - Footer context line with the short report id, and a trailing divider so stacked alerts read cleanly in a busy channel.

- Updated dependencies [ae878a1]
  - @mushi-mushi/plugin-sdk@0.7.0

## 0.2.5

### Patch Changes

- 144906a: Integrations & QA notification wave, plus correctness/security hardening.

  **Web SDK** — Added opt-in W3C trace-context propagation: when `capture.tracePropagation.enabled` is set with a `corsUrls` allowlist, outbound fetch requests carry `traceparent` and `x-mushi-session` headers and the generated `traceId` is recorded on the network entry, so frontend reports correlate with backend spans. Fixed a wiring bug where the config and session id were never passed through to the network capture, leaving the feature unreachable.

  **Node SDK** — New Express/Hono-style middleware (`@mushi-mushi/node`) that reads `traceparent` / `x-mushi-session` and posts backend spans to `/v1/ingest/spans` for trace correlation.

  **CLI** — New `integrations`, `slack`, `qa`, `tdd`, and `keys` commands. `mushi doctor --qa-stories` now queries the real `/qa-coverage` endpoint (the previous `/qa-stories` list path returned 404).

  **MCP** — New TDD and notification tools. `get_qa_story_run` now resolves the run via the runs list instead of a non-existent single-run route.

  **plugin-slack-app** — Manifest OAuth redirect URL and scopes corrected.

  **Security** — Slack OAuth `state` is now HMAC-signed and verified (with expiry and constant-time comparison) on the callback, closing a cross-tenant token-write vector, and the OAuth `redirect_uri` now points at the registered Supabase functions callback. (Server-side; ships via the edge-function deploy.)

## 0.2.4

### Patch Changes

- Updated dependencies [0c66aa9]
  - @mushi-mushi/plugin-sdk@0.6.0

## 0.2.3

### Patch Changes

- Updated dependencies
  - @mushi-mushi/plugin-sdk@0.5.0

## 0.2.2

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/plugin-sdk@0.4.0

## 0.2.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/plugin-sdk@0.3.1

## 0.2.0

### Minor Changes

- 81336e9: Wave G3 — plugin marketplace deepens from webhooks to first-class apps.
  - `@mushi-mushi/plugin-sdk`: runtime Zod-like event envelope validation (`event-schema`) and a `mushi-plugin` dev CLI with `simulate | sign | verify` for local plugin development.
  - `@mushi-mushi/plugin-jira` (new): Atlassian OAuth 2.0 (3LO) + PKCE install flow, `JiraClient` for create / transition / comment, bidirectional handler that maps Mushi events (`report.created`, `status.changed`, `fix.applied`) to Jira issue lifecycle.
  - `@mushi-mushi/plugin-slack-app` (new): Slack App manifest, request-signature verification, OAuth v2 install, `/mushi` slash command router (replaces the legacy incoming-webhook-only plugin).

### Patch Changes

- Updated dependencies [81336e9]
  - @mushi-mushi/plugin-sdk@0.3.0
