# Mushi Mushi SDK upgrades (0.x → 1.x)

Source: https://kensaur.us/mushi-mushi/docs/migrations/mushi-sdk-upgrade

---
title: 'Mushi Mushi SDK upgrades (0.x → 1.x)'
description: Upgrade @mushi-mushi packages from 0.x to the current 1.x releases. The real breaking changes by package, the version-bump command, and the current versions.
---

# Mushi Mushi SDK upgrades (0.x → 1.x)

 

  **Most packages are on 1.x.** `@mushi-mushi/core` 1.33.4, `web` and
  `react` 1.33.3, `node` 1.3.4, `capacitor` 1.1.4, `vue` / `svelte` /
  `angular` 1.0.4 (npm, 2026-10-29). `@mushi-mushi/react-native` is still
  0.x (0.24.4). The native iOS and Android SDKs are 0.4.0 and are not on
  npm. Read each package&apos;s CHANGELOG, then run `npx mushi-mushi upgrade`
  to bump versions.

## Breaking changes from 0.x

Taken from the 1.0.0 entries in each package&apos;s `CHANGELOG.md`, except the React Native `endpoint` row, which comes from the SDK source (React Native is still 0.x):

| Package | What changed at 1.0 | What you do |
|---------|---------------------|-------------|
| `@mushi-mushi/core`, `web`, `react` | No breaking changes from 0.9. 1.0 added `identify`, `setTag` / `setTags` / `clearTag`, `addBreadcrumb` and structured `captureException`. | Bump the version. |
| `@mushi-mushi/vue` | `MushiPlugin` calls `Mushi.init()` itself and depends on `@mushi-mushi/web`. | Remove your own `Mushi.init(config)` call and the separate `@mushi-mushi/web` install. |
| `@mushi-mushi/svelte` | `initMushi()` calls `Mushi.init()` itself. | Remove your own `Mushi.init(config)` call. |
| `@mushi-mushi/angular` | `provideMushi()` calls `Mushi.init()` itself. | Remove your own `Mushi.init(config)` call. |
| `@mushi-mushi/capacitor` | `Mushi.configure()` is the init call (`Mushi.init()` is now an alias for it). API keys use the `mushi_*` format. | Check your key starts with `mushi_`. |
| `@mushi-mushi/node` | Stable 1.0 API, no functional changes from 0.x. | Bump the version. |
| `@mushi-mushi/react-native` (still 0.x) | `MushiProvider` accepts a `config` object as well as bare props, and reads env vars when neither is set. `endpoint` is deprecated in favour of `apiEndpoint`. | Rename `endpoint` to `apiEndpoint`. |

## What stays stable

Within 1.x, these are meant not to break:

- The `Mushi.init({ projectId, apiKey })` shape and the instance it returns.
- Instance methods such as `setUser`, `setMetadata`, `captureEvent`,
  `captureException`, `open` and `report({ category })`.
- The `<MushiProvider>` component in React (and the framework equivalents).
- Wire-format API endpoints (`/v1/reports`, `/v1/admin/*`).
- The MCP server protocol.

Check the CHANGELOG before bumping for:

- Internal capture types exported via `@mushi-mushi/core`.
- Bundled-CSS export paths and default privacy-redaction lists.

If you build only against the documented public API (everything under
`/sdks/*` in these docs), most upgrades are a single version bump.

## Changes within 1.x

| Version | Package | What changed | What you do |
|---------|---------|--------------|-------------|
| 1.42 | `@mushi-mushi/web` | `getLocale()` from `@mushi-mushi/web/i18n` no longer returns seven strings the widget never showed: `widget.title`, `widget.submit`, `widget.submitted`, `widget.error`, `step3.elementButton`, `assistant.hubDescription` and `flows.featureRequest.label`. The keys stay in `MushiLocale`, optional and deprecated, so your code still compiles. The widget looks and behaves the same. | Nothing, unless your own UI read one of these strings: then keep your own copy of it. For the feature-request card's label, set `featureRequestLabel` in the widget config. |

## Migration checklist

Each package ships its own CHANGELOG.md in the GitHub repo (e.g. @mushi-mushi/web). Skim the latest entry for breaking changes.</> },
    { id: 'pin-current', label: 'Pin your current versions before upgrading', content: <>If you&apos;re on a range like "@mushi-mushi/react": "^1.x.y", change to the exact pin first so your lockfile is clean.</> },
    { id: 'codemod', label: 'Bump the packages', content: {`npx mushi-mushi upgrade --dry-run   # show the install command
npx mushi-mushi upgrade             # bump @mushi-mushi/* to the latest stable versions`} },
    { id: 'manual-review', label: 'Apply the code changes yourself', content: <>The upgrade command only changes versions; it does not rewrite code. Apply the breaking changes listed above by hand, and re-check CSP rules and custom widget styling.</> },
    { id: 'rebuild', label: 'Rebuild + run your test suite', content: <>Type errors usually surface here. Most are easy one-line fixes.</> },
    { id: 'smoke-test', label: 'Smoke-test on a real device / browser', content: <>Submit a test report. Confirm console + network + screenshot capture still work and the report lands in the admin console.</> },
    { id: 'update-prod', label: 'Roll out to production behind a canary', content: <>If the new version captures less or captures the wrong thing, roll back by pinning the previous versions.</> },

/>

## Current versions

From the npm registry on 2026-10-29:

| Package | Version |
|---------|---------------|
| `@mushi-mushi/core` | 1.33.4 |
| `@mushi-mushi/web` / `react` | 1.33.3 |
| `@mushi-mushi/vue` / `svelte` / `angular` | 1.0.4 |
| `@mushi-mushi/node` | 1.3.4 |
| `@mushi-mushi/capacitor` | 1.1.4 |
| `@mushi-mushi/react-native` | 0.24.4 |
| `@mushi-mushi/cli` | 0.35.0 |
| `@mushi-mushi/mcp` | 0.30.0 |
| iOS (CocoaPods / SwiftPM) and Android (Gradle) | 0.4.0, not on npm |

See the [SDK index](/sdks) version matrix for the live workspace snapshot.
