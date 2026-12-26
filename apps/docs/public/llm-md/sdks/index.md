# SDK reference

Source: https://kensaur.us/mushi-mushi/docs/sdks

---
title: SDK reference
description: Bug-reporting SDKs for React, Vue, Svelte, Angular, React Native, Capacitor and Node, installed by npx mushi-mushi, plus preview iOS, Android and Flutter SDKs.
---

# SDK reference

An SDK is the small piece of code you add to your app. Mushi Mushi's SDK shows
the report button and sends each report, with a screenshot and what the app
was doing, to your project.

**Most apps need one package: `mushi-mushi`.** Run `npx mushi-mushi` in your
app's folder and it installs the SDK for you
([how the setup works](/sdks/launcher)). Phone apps built with React Native,
Expo or Capacitor get their own package, which the same command installs.

| Your app | Install | Import from |
| --- | --- | --- |
| React, Next.js, Remix | `mushi-mushi` | `mushi-mushi/react` |
| Vue, Nuxt | `mushi-mushi` | `mushi-mushi/vue` |
| Svelte, SvelteKit | `mushi-mushi` | `mushi-mushi/svelte` |
| Angular 17+ | `mushi-mushi` | `mushi-mushi/angular` |
| Astro, Solid, plain JavaScript | `mushi-mushi` | `mushi-mushi` |
| Node (Express, Fastify, Hono) | `mushi-mushi` | `mushi-mushi/node` |
| React Native, Expo | `@mushi-mushi/react-native` | `@mushi-mushi/react-native` |
| Capacitor, Ionic | `@mushi-mushi/capacitor` | `@mushi-mushi/capacitor` |

The rest of this page is the full reference: every package, its version and
how mature it is.

Mushi Mushi's npm packages ship on independent semver tracks (see [npm](https://www.npmjs.com/org/mushi-mushi) for live versions). Current workspace snapshots:

| Package | Version |
| --- | --- |
| @mushi-mushi/core, @mushi-mushi/web | 1.50.x |
| @mushi-mushi/react | 1.41.x |
| @mushi-mushi/react-native | 0.29.x |
| @mushi-mushi/cli | 0.54.x |
| @mushi-mushi/mcp | 0.40.x |
| @mushi-mushi/capacitor | 1.3.x |
| @mushi-mushi/node | 1.3.x |
| @mushi-mushi/angular, @mushi-mushi/vue, @mushi-mushi/svelte | 1.0.x |
| mushi-mushi (launcher) | 1.50.x |

See [Project ID & API keys](/concepts/credentials) for credential formats (project UUID, and the one `mushi_…` key format every SDK and the MCP server share).

## Maturity, honestly

Version numbers don't tell the maturity story (a 1.0.x wrapper can be
younger and less used than a 0.x SDK), so this table says it directly: what
each tier means and where each package sits.

| Tier | What it means | Packages |
| --- | --- | --- |
| **Battle-tested** | Runs in production apps daily, including the Mushi Mushi console itself; full capture surface; deep test suites | `mushi-mushi` (web SDK), `mushi-mushi/core`, `mushi-mushi/react`, `@mushi-mushi/react-native`, `@mushi-mushi/cli`, `@mushi-mushi/mcp` |
| **Solid** | Complete for the documented surface, used in real apps, smaller scope | `@mushi-mushi/capacitor`, `mushi-mushi/node`, `@mushi-mushi/adapters` |
| **Functional wrapper** | Thin framework binding over the `mushi-mushi` web SDK (100 to 200 lines each); everything documented works, but expect fewer framework-specific niceties | `mushi-mushi/vue`, `mushi-mushi/svelte`, `mushi-mushi/angular` |
| **Native preview** | Full native implementations, not yet published to CocoaPods, Maven Central or pub.dev; install from the GitHub repo | iOS (Swift), Android (Kotlin), Flutter |

If a "functional wrapper" is missing something you need, the underlying
[`mushi-mushi`](/sdks/web) API is always available alongside it, and
[issues](https://github.com/kensaurus/mushi-mushi/issues) for framework
bindings get prioritized by demand.

The JS packages are MIT-licensed; the server packages (`@mushi-mushi/server`, `@mushi-mushi/agents`, `@mushi-mushi/verify`) are AGPLv3, an OSI-approved open-source license. A small enterprise-edition boundary (`packages/server/ee/`) is source-available but commercial for production use.

## Web & frameworks

| Package | Registry | Description |
| --- | --- | --- |
| [`mushi-mushi`](/sdks/web) | npm | Browser SDK: report widget, breadcrumbs, session replay, optional WASM pre-classifier |
| [`mushi-mushi/core`](/sdks/core) | npm (subpath of `mushi-mushi`) | Shared primitives: `normaliseThrown`, `createBreadcrumbBuffer`, `captureEnvironment` |
| [`mushi-mushi/react`](/sdks/react) | npm (subpath of `mushi-mushi`) | React provider + hooks + `<MushiRewardsBadge />` |
| [`mushi-mushi/vue`](/sdks/vue) | npm (subpath of `mushi-mushi`) | Vue 3 plugin + composables |
| [`mushi-mushi/svelte`](/sdks/svelte) | npm (subpath of `mushi-mushi`) | Svelte stores + context |
| [`mushi-mushi/angular`](/sdks/angular) | npm (subpath of `mushi-mushi`) | Angular service, error handler and `provideMushi()` |
| [`@mushi-mushi/adapters`](/sdks/adapters) | npm | Inbound observability webhooks (Sentry, Datadog, Bugsnag, …) |

## Server

| Package | Registry | Description |
| --- | --- | --- |
| [`mushi-mushi/node`](/sdks/node) | npm (subpath of `mushi-mushi`) | Forward unhandled exceptions + HTTP error handlers |

## Mobile & native

| Package | Registry | Description |
| --- | --- | --- |
| [`@mushi-mushi/react-native`](/sdks/react-native) | npm | React Native SDK: shake-to-report, bottom-sheet widget, offline queue |
| [`MushiMushi`](/sdks/ios) | Preview: SwiftPM from `master` (no CocoaPods yet) | iOS / macOS / tvOS native Swift SDK |
| [`dev.mushimushi:mushi-android`](/sdks/android) | Preview: build from source (not on Maven Central yet) | Android Kotlin SDK, bottom-sheet widget, file-backed queue |
| [`mushi_mushi`](/sdks/flutter) | Preview: `git:` dependency (not on pub.dev yet) | Flutter SDK written in Dart, `sensors_plus` shake detection |
| [`@mushi-mushi/capacitor`](/sdks/capacitor) | npm | Capacitor plugin that wraps the native SDKs for hybrid apps |

## Tooling & automation

| Package | Registry | Description |
| --- | --- | --- |
| [`@mushi-mushi/cli`](/sdks/cli) | npm | Project setup, RAG indexing, report management, `mushi migrate` |
| [`mushi-mushi`](/sdks/launcher) | npm | The one package: the `npx mushi-mushi` setup wizard, `--template` starter apps, and the web, framework and Node SDKs above |
| [`@mushi-mushi/mcp`](/sdks/mcp) | npm | MCP server: triage reports from Cursor (now Grok Build), Claude, Codex |
| [`@mushi-mushi/mcp-ci`](/sdks/mcp-ci) | npm | GitHub Action: triage-coverage gate, fix dispatch, pre-release gates, crawler sign-in |
| [`mushi-mushi/eslint`](/sdks/eslint-plugin) | npm (subpath of `mushi-mushi`; was `eslint-plugin-mushi-mushi`) | Lint rules for buttons whose click does nothing (`no-dead-handler`) and leftover fake data (`no-mock-leak`) |

## Infrastructure & advanced

| Package | Registry | Description |
| --- | --- | --- |
| [`@mushi-mushi/wasm-classifier`](/sdks/wasm-classifier) | npm | On-device pre-classifier (heuristic; ONNX mode experimental) that drops junk before sending |
| [`@mushi-mushi/plugin-sdk`](/sdks/plugin-sdk) | npm | Build your own Marketplace plugin |
| [`@mushi-mushi/inventory-schema`](/sdks/inventory-schema) | npm | Zod schemas for `inventory_nodes` and user stories |
| [`@mushi-mushi/inventory-auth-runner`](/sdks/inventory-auth-runner) | npm | Logs in with Playwright from your `inventory.yaml` auth script so the crawler can reach pages behind a login |

## Recipes & presets

| Page | Description |
| --- | --- |
| [SDK presets](/sdks/presets) | `production-calm`, `beta-loud`, `manual-only`, `internal-debug` |
| [Next.js App Router + CSP](/sdks/nextjs-app-router-csp) | Content-Security-Policy allowlist for the widget |
| [Next.js static export](/sdks/nextjs-static-export) | Static export + client-only init |
| [Capacitor bottom dock](/sdks/capacitor-bottom-dock) | Anchor widget above tab bars |
| [Sentry Replay coexistence](/sdks/sentry-replay-coexistence) | Run Mushi Mushi replay alongside Sentry |
| [Screenshot preview & consent](https://github.com/kensaurus/mushi-mushi/blob/master/docs/SDK_SCREENSHOT_PREVIEW.md) | Visible preview + privacy caption (`screenshotSensitiveHint`, 1.19+) |

## Installation

```bash
# Browser app, React, Vue, Svelte, Angular or Node
npm install mushi-mushi

# React Native
npm install @mushi-mushi/react-native

# MCP server
npx @mushi-mushi/mcp
```

Already on `@mushi-mushi/react`, `@mushi-mushi/web` or another `@mushi-mushi/*` SDK? It keeps working and keeps getting updates. `mushi-mushi` ships the same code; switch when you like by changing the import path.

## Upgrade from 0.x

See the [@mushi-mushi/* 0.x → 1.0 migration guide](/migrations/mushi-sdk-upgrade) for breaking-change details and a codemod.
