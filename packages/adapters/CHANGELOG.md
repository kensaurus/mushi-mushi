# @mushi-mushi/adapters

## 0.2.13

### Patch Changes

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [fa57067]
- Updated dependencies [366fe80]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
  - @mushi-mushi/core@1.41.0

## 0.2.12

### Patch Changes

- f318574: npm descriptions and READMEs now say who each package is for. To add Mushi Mushi to an app, install `mushi-mushi`; the integration and tooling packages say when you need them, and the SDK READMEs show the matching `mushi-mushi/<framework>` import. No code changes.
- Updated dependencies [f318574]
  - @mushi-mushi/core@1.35.0

## 0.2.11

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/core@1.33.6

## 0.2.10

### Patch Changes

- 15ba9ce: The Honeycomb and New Relic adapters now read the payloads those tools send by default. Honeycomb's trigger webhook names the trigger `id` (not `trigger_id`). A New Relic workflow's default payload (`id`, `title`, `issueUrl`, `priority: "CRITICAL"`, `impactedEntities`, `alertConditionNames`, `alertPolicyNames`) used to produce a report titled only "New Relic incident" with no severity or link; it now carries the title, severity (CRITICAL / HIGH / MEDIUM / LOW), component, condition, policy and issue link. The older fields still work. Datadog, Honeycomb, New Relic and Grafana/Loki now have tests built on sample payloads.
- 271abb8: The npm pages now open with what the package does, how to install it, a short example that matches the current API, and a link to its docs page. The examples that named options or functions the SDKs no longer have are corrected.
- Updated dependencies [271abb8]
  - @mushi-mushi/core@1.33.3

## 0.2.9

### Patch Changes

- f5e94ce: The `sentry`, `bugsnag`, `rollbar`, `crashlytics`, `firebase-analytics`, `cloudwatch` and `opsgenie` subpath imports now resolve. They were declared in `exports` but never built, so importing any of them failed with a module-not-found error.
- f5e94ce: npm metadata. The author link on the npm page now points at an account that exists: the maintainer's GitHub profile, instead of a Bluesky handle that was never registered. The Node floor is `>=20.19.0`, the same as `@mushi-mushi/core`. The `funding` field is gone, because it pointed at a GitHub Sponsors page that is not enabled and `npm fund` listed a dead link.
- f5e94ce: Smaller install. The package no longer ships the repository's `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md` — 32 KB in every tarball, more than the code in some packages. They are still in the GitHub repository the npm page links to.
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [b1f5b88]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
- Updated dependencies [f5e94ce]
  - @mushi-mushi/core@1.29.0

## 0.2.8

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/core@1.0.0

## 0.2.7

### Patch Changes

- Updated dependencies [5e04203]
  - @mushi-mushi/core@0.9.0

## 0.2.6

### Patch Changes

- Updated dependencies [ef0036d]
  - @mushi-mushi/core@0.8.0

## 0.2.5

### Patch Changes

- Updated dependencies [15462c8]
  - @mushi-mushi/core@0.7.0

## 0.2.4

### Patch Changes

- Updated dependencies [48858bb]
  - @mushi-mushi/core@0.5.0

## 0.2.3

### Patch Changes

- d4d6933: Growth plan — storefronts pass (2026-04-24)

  Phase 0 of the zero-budget 90-day growth plan: polishing the npm pages and
  README so they convert attention into stars and installs. No behaviour changes;
  metadata only.
  - **npm keyword arrays expanded across all 14 publishable packages.** Added
    discoverability terms developers actually type into npm search:
    `user-report`, `feedback-widget`, `sentry-alternative`, `auto-fix`,
    `llm-ops`, `ai-agent`, plus framework-appropriate specifics (e.g.
    `claude-code`, `codex`, `copilot` on `@mushi-mushi/mcp`). Keyword counts
    after the pass: 14–32 per package.
  - **README star CTA footer.** Added the bilingual _"もしMushi-chanのお役に立てたら、
    ⭐ をひとつ"_ line with links to the stargazers page, issue tracker, and
    Bluesky handle. Research says a single explicit star ask converts 2–5% of
    lurkers.
  - **New `docs/marketing/` folder** with the full growth kit: `VOICE.md`,
    `STOREFRONTS.md`, `snippets.md` (drafted hooks, Show HN, Reddit, LinkedIn,
    dev.to, Product Hunt, YouTube Short), `launch-week.md`, `content-plan.md`
    (8 compounding blog post outlines), `drip-channels.md` (11 awesome-lists,
    9 newsletter targets, Discord / Slack etiquette), `social-cadence.md`
    (Bluesky / X weekly rhythm), and `measurement.md` (the 5 numbers to watch
    each Friday).

  No SDK surface or runtime changes — safe to land before any launch week.

- Updated dependencies [d4d6933]
  - @mushi-mushi/core@0.4.1

## 0.2.2

### Patch Changes

- Updated dependencies [71b2fe8]
  - @mushi-mushi/core@0.4.0

## 0.2.1

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/core@0.3.1

## 0.2.0

### Minor Changes

- 81336e9: Initial release — `@mushi-mushi/adapters` turns any monitoring tool into a Mushi report source.
  - Datadog monitor alerts → Mushi report.
  - Honeycomb triggers → Mushi report.
  - New Relic alert policies → Mushi report.
  - Grafana Alertmanager / Loki → Mushi report.

  Each adapter exposes both a pure `translate<Vendor>()` function and a ready-to-mount `create<Vendor>WebhookHandler()` so Mushi slots in alongside whatever observability stack you already run.

### Patch Changes

- Updated dependencies [81336e9]
  - @mushi-mushi/core@0.3.0
