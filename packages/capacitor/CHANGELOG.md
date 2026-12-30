# @mushi-mushi/capacitor

## 1.3.4

### Patch Changes

- 04dea64: On iOS and Android, emails, tokens and phone numbers are now also taken out of a report's `metadata`, at any depth, before it leaves the phone, and the sign-in code out of an address in a text. Before, only the description, the summary and the breadcrumbs were cleaned there. Who the report is about (`user`, `userId`, `userEmail`, `userName`) stays as you sent it. An email written with `%40` in an address is taken out as well, and a full ISO time stays readable. What you switched off in `pii` now stays in every field; until now the last cleaning before sending ignored that setting. On Android a whole number in `metadata` stays whole, also in a report that waited offline.

## 1.3.3

### Patch Changes

- 2a0ccf6: Android: the plugin named a constant that did not exist, so an Android app with it could not be built; it is there now. Reports go out from the first second. Before, none left the phone until the app had been in the background once, while `report()` answered `accepted: true`, and the button, the shake and `showWidget()` did nothing. The type file, the README and the docs now say which five calls work only in the browser, and the README no longer says that the browser preview needs an `endpoint`.
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
- Updated dependencies [2a0ccf6]
  - @mushi-mushi/core@1.51.0

## 1.3.2

### Patch Changes

- 96e0032: In Capacitor apps the report form opens only when somebody asks for it. On Android it could open by itself after three quick taps or on a slow screen.
- 96e0032: On iPhone the plugin now loads. Before, no call reached it, so no report button appeared.
- Updated dependencies [96e0032]
  - @mushi-mushi/core@1.50.1

## 1.3.1

### Patch Changes

- 427a786: Reports arrive more reliably: one that does not get through is sent once more in another form, then kept and tried again for 24 hours.
- Updated dependencies [88e8778]
- Updated dependencies [88e8778]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [9b16f0a]
- Updated dependencies [427a786]
- Updated dependencies [41a9abf]
- Updated dependencies [41a9abf]
- Updated dependencies [59d6c70]
- Updated dependencies [8c411d2]
  - @mushi-mushi/core@1.50.0

## 1.3.0

### Minor Changes

- a22e9a6: The reporter token on a device now opens only its own person's reports.

  - When a person signed in on this device before, a new page load keeps their reports closed until a sign-in names them again. Until then every call uses a token for this page only, "Your reports" says "Sign in to see your reports.", and a report's receipt says "Sent. Sign in to follow its progress."
  - Anyone else who signs in becomes a new reporter: the last person's stored token and marks are removed before their first report (a report waits for the check).
  - The mark of who signed in is one set per device: `s2:` plus SHA-256 of a per-device salt and the id, whichever way the app named the person (`identify()`/`setUser()` or `identifyWithToken()`). Old marks still match and are rewritten. A second id named the other way is linked to the person only within 30 seconds (monotonic clock) of the sign-in that confirmed the page, once per page load.
  - Storage that can't be read keeps the reports closed and removes nothing.
  - `identifyWithToken(null)` now closes the reports and clears the signed-in identity, but forgets nothing else: a failed token refresh keeps this page's log, and the same person's next token opens the reports again. On a device where nobody was ever marked, a visitor's reports stay open.
  - **`reset()` on sign-out is now required.** Call it whichever way you sign people in; the docs say so, and `npx mushi-mushi` warns when it finds no reset near your sign-out code.
  - When a token is replaced, the web SDK ends that token's push subscription.
  - Core: `claimReporterToken(projectId, kind, id, settled?)` takes a callback for the result of the check; new `reporterConfirmed`, `reporterSettled`, `unconfirmReporter` and `onReporterTokenDropped`.

### Patch Changes

- 6c37984: Every report gets one last scrub before it is sent or stored to send later, whichever SDK built it, and after your `beforeSend` / `beforeSendFeedback`. It covers the description, console and network lines, the timeline, breadcrumbs, the selected element's text and your `metadata`. Who the report is about (`user`, `userId`, `userEmail`, `userName`) is kept as you set it. Sign-in codes and tokens in an address quoted in text (`?code=…`, `?token=…`) are now scrubbed too, and an email, a JWT or a key in an address's path (`/users/jake@example.com`) is replaced. IDs in paths stay as they are, so routes still group. Capacitor's `report()` and React Native's offline queue use the same scrub. The page inventory's title, summary and request paths are scrubbed the same way.

  New in `@mushi-mushi/core`: `scrubReport()` and `scrubDiscovery()`.

- Updated dependencies [d1111e4]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [6c37984]
- Updated dependencies [a22e9a6]
  - @mushi-mushi/core@1.49.0

## 1.2.2

### Patch Changes

- 689485f: Reports follow the person who sent them.

  - `reset()` is new on the web and React Native SDKs. Call it on sign-out when you identify people with `identify()` or `setUser()`. `identifyWithToken(null)` does the same, and so does identifying a different person. The next person starts as a new reporter. A visitor who signs in for the first time keeps their earlier reports.
  - A report saved offline is sent with its author's identity, or with none when that person is no longer signed in. Two apps on one origin keep their saved reports apart.
  - React Native: a saved report that cannot be sent no longer drops the ones after it.
  - Page addresses are sent without the values of sensitive parameters, also in a `#name=value` ending.
  - The text of a clicked element follows your privacy selectors, as the element picker already did.
  - The rewards badge shows the tier's name.

  Upgrade notes:

  - With `identify()` alone, reports sent before a sign-out no longer show in the widget after signing back in. Use `identifyWithToken()` if people should find them again.
  - The rewards badge and the rewards question load on demand.

- Updated dependencies [689485f]
- Updated dependencies [b3ee456]
- Updated dependencies [0611a07]
  - @mushi-mushi/core@1.48.0

## 1.2.1

### Patch Changes

- 366fe80: npm descriptions and READMEs now open with one sentence: "The bug button for apps built with AI." Each package then says what it is (ADR 0075). The MCP registry card matches the @mushi-mushi/mcp npm card, and the MCP docs index carries the new landing description.
- Updated dependencies [fa57067]
- Updated dependencies [366fe80]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
- Updated dependencies [fa57067]
  - @mushi-mushi/core@1.41.0

## 1.2.0

### Minor Changes

- cfd3e54: - **`report()` no longer sends a screenshot the reporter never saw.** On iOS and Android it captured the screen at submit. It now sends only the `screenshot` you pass: take one with `captureScreenshot()` before your form opens, show it there, and pass what the reporter keeps. Thanks to [PeepSo](https://peepso.com) for flagging this.
  - **`captureScreenshot()` works on Android.** It always returned `null`; it now returns a base64 JPEG of the current screen.
  - **The native bottom sheet (`useNativeWidget`) shows its screenshot** with a Remove button; only a screenshot still shown is sent.

## 1.1.5

### Patch Changes

- 184d4ea: The README and the npm description now use the full product name, Mushi Mushi, everywhere instead of a shortened "Mushi". In `@mushi-mushi/mcp`, `search_mushi_docs` and `get_mushi_doc` also return the updated docs pages and the corrected auto-fix-loop blog post.
- Updated dependencies [184d4ea]
  - @mushi-mushi/core@1.33.6

## 1.1.4

### Patch Changes

- 15ba9ce: The web fallback (`ionic serve`, browser previews) now sends reports to the hosted Mushi API when `configure()` has no `endpoint`, the same default as `@mushi-mushi/web` and the README. It used to leave the client unset, so every `report()` threw "endpoint not configured". Set `endpoint` only when self-hosting.
- 271abb8: The npm pages now open with what the package does, how to install it, a short example that matches the current API, and a link to its docs page. The examples that named options or functions the SDKs no longer have are corrected.
- Updated dependencies [271abb8]
  - @mushi-mushi/core@1.33.3

## 1.1.3

### Patch Changes

- 8378a94: iOS: the offline queue flushes one report at a time in order, stops at the first failure and clears only what was delivered. A failed report keeps its place, is no longer re-queued as a duplicate, and is not lost when a later one succeeds. Overlapping flushes no longer run at once, and `flushQueue()` resolves with the real delivered count instead of always `0`.
  Android: `setMetadata(key, null)` removes the key instead of storing a JSON null placeholder. Report context `timestamp` is an ISO-8601 string like iOS and the JS SDKs. The native report sheet sizes its padding and corners in dp, so it looks the same on every screen density. Version overrides resolve through `findProperty`, so a value set only in `gradle.properties` no longer fails the build.
- Updated dependencies [8378a94]
- Updated dependencies [a3224b7]
- Updated dependencies [11e2176]
  - @mushi-mushi/core@1.32.3

## 1.1.2

### Patch Changes

- f5e94ce: `pod install` and `npx cap sync ios` work. The podspec depended on a `MushiMushi` pod that is not published on CocoaPods trunk, so installing the plugin in an iOS app failed. The pod now compiles the iOS SDK sources that ship inside this package, the same sources the Swift Package Manager build uses. The README's setup example uses the project API key (`mushi_…`) from **Projects → API Keys**, the same key as the web SDK.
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

## 1.1.1

### Patch Changes

- 90bc9d5: Use the project-scoped reporter token (`getReporterToken(projectId)`) for submit, My Reports, comments, replies, and reopen so multi-project Capacitor hosts on the same origin no longer share a single anonymous reporter identity. Adds an explicit config guard on the reporter-inbox methods.
- Updated dependencies [90bc9d5]
  - @mushi-mushi/core@1.21.0

## 1.1.0

### Minor Changes

- 679b158: Page-aware in-SDK assistant, signed end-user identity, and shared design tokens.

  - **In-SDK assistant ("Ask" tab):** the web widget gains a knowledge-grounded `Ask` tab backed by `apiClient.askAssistant({ message, threadId, context })`. New `MushiAssistantConfig` / `MushiAssistantStep` / `MushiAssistantReply` types in `@mushi-mushi/core`.
  - **Page context:** `publishPageContext()` lets the host publish the current route/title/summary/filters/selection so the assistant and reports are page-aware. New `MushiPageContext` type.
  - **Signed identity:** `identifyWithToken({ token })` forwards a host-minted identity JWT on the `X-Mushi-User-Token` header (verified server-side) — the trust anchor for "My Reports", rewards, and the per-user assistant index. Added on web and the Capacitor bridge. `@mushi-mushi/core` exports `buildIdentityClaims`, `parseIdentityToken`, and `MUSHI_IDENTITY_TOKEN_PREFIX`.
  - **Design tokens:** `@mushi-mushi/core` now exports `mushiTokens` / `mushiPalette` plus `MUSHI_COLORS_LIGHT`, `MUSHI_COLORS_DARK`, `MUSHI_SPACING`, `MUSHI_RADIUS`, `MUSHI_TYPE`, `MUSHI_Z`, `MUSHI_MOTION`, `MUSHI_GEOMETRY`, and `MUSHI_COPY` so every SDK skins the widget from one source.

### Patch Changes

- Updated dependencies [679b158]
  - @mushi-mushi/core@1.17.0

## 1.0.0

### Major Changes

- bba5664: Graduate capacitor, node, vue, svelte, and angular to v1.0.0 — the coordinated stable release across all platform SDKs.

  These packages have been in 0.x "pre-production" labelling despite being widely used in production. The API surface is stable and locked by tests. This major bump signals production-readiness and aligns the full `@mushi-mushi/*` suite on 1.x semver so new teams aren't deterred by 0.x labels.

  Breaking changes from 0.x:
  - `@mushi-mushi/vue`: `MushiPlugin` no longer requires a second `Mushi.init()` call or separate `@mushi-mushi/web` install — the plugin handles it internally. Remove any explicit `Mushi.init(config)` call when using `MushiPlugin`.
  - `@mushi-mushi/svelte`: `initMushi()` no longer requires a second `Mushi.init()` call. Remove explicit `Mushi.init(config)` calls.
  - `@mushi-mushi/angular`: `provideMushi()` no longer requires a second `Mushi.init()` call. Remove explicit `Mushi.init(config)` calls.
  - `@mushi-mushi/react-native`: `MushiProvider` now also accepts a `config` prop (object shape) as an alias to bare props, and reads env vars when neither is supplied.
  - `@mushi-mushi/node`: stable 1.0 API — `MushiNodeClient`, `attachUnhandledHook`, framework adapters. No functional changes from 0.x.
  - `@mushi-mushi/capacitor`: stable 1.0 API — `Mushi.configure()` is the canonical init call (not `Mushi.init()`). API key format is now consistently `mushi_*`.

## 0.8.0

### Minor Changes

- 59d6fce: Reporter two-way loop + fix-merge surface across the SDKs.

  ## @mushi-mushi/core
  - Add reporter verify/reopen API client methods and the `not_fixed` feedback signal to the public types.

  ## @mushi-mushi/web
  - Reporter widget can confirm a fix (verify) or flag a regression (reopen), and opt into email delivery for status updates.

  ## @mushi-mushi/cli
  - New fix-merge lifecycle commands wired to the console merge endpoints.

  ## @mushi-mushi/mcp
  - New MCP tools: `merge_fix`, `refresh_ci`, and `reopen_report`; `transition_status` now covers the `verified` / `reopened` states.

  ## @mushi-mushi/mcp-ci
  - CLI surface updated for the new fix-merge and CI-refresh tools.

  ## @mushi-mushi/react-native
  - Bottom-sheet widget gains reporter verify/reopen actions and notification opt-in.

  ## @mushi-mushi/capacitor
  - Plugin definitions and web bridge updated for the reporter verify/reopen flow.

### Patch Changes

- Updated dependencies [59d6fce]
  - @mushi-mushi/core@1.11.0

## 0.7.3

### Patch Changes

- b2089cb: Fix six edge-case failure paths discovered during the May 27 Copilot code review.

  **@mushi-mushi/core**
  - Offline queue: permanently evict reports that return HTTP 400, HTTP 422, `INGEST_ERROR`, or `VALIDATION_ERROR` codes — previously one bad report blocked all subsequent retries in the same flush cycle.
  - API client: improved error message extraction from non-JSON responses so offline-queue eviction logic receives the structured error code instead of a generic string.

  **@mushi-mushi/cli**
  - `nudge`: numeric flags (`--min-rating`, `--max-rating`, `--limit`) now validate that values are finite integers in valid ranges; previously NaN propagated silently to the API producing unexpected results.

  **@mushi-mushi/capacitor**
  - iOS `BreadcrumbCollector`: `maxMessageLength` floor corrected from 50 → 1; the old value silently inflated every breadcrumb message to at least 50 chars, breaking exact-match assertions in downstream tests.

- Updated dependencies [b2089cb]
  - @mushi-mushi/core@1.7.2

## 0.7.2

### Patch Changes

- ef25a84: Fix six edge-case failure paths discovered during the May 27 Copilot code review.

  **@mushi-mushi/core**
  - Offline queue: permanently evict reports that return HTTP 400, HTTP 422, `INGEST_ERROR`, or `VALIDATION_ERROR` codes — previously one bad report blocked all subsequent retries in the same flush cycle.
  - API client: improved error message extraction from non-JSON responses so offline-queue eviction logic receives the structured error code instead of a generic string.

  **@mushi-mushi/cli**
  - `nudge`: numeric flags (`--min-rating`, `--max-rating`, `--limit`) now validate that values are finite integers in valid ranges; previously NaN propagated silently to the API producing unexpected results.

  **@mushi-mushi/capacitor**
  - iOS `BreadcrumbCollector`: `maxMessageLength` floor corrected from 50 → 1; the old value silently inflated every breadcrumb message to at least 50 chars, breaking exact-match assertions in downstream tests.

- Updated dependencies [ef25a84]
- Updated dependencies [740df06]
  - @mushi-mushi/core@1.7.0

## 0.7.1

### Patch Changes

- de46c73: Fix `BreadcrumbCollector` iOS: clamp `maxMessageLength` floor to 1 instead of
  50 so callers can request smaller buffers for tests and specialised use
  cases. The previous `Swift.max(50, ...)` silently overrode any caller value
  below 50 — undocumented hidden policy that broke
  `BreadcrumbCollectorTests.testMessageTruncatedAtMaxLength`. Default
  behaviour (`maxMessageLength: 500`) is unchanged for everyone who does not
  pass an explicit small value. Also drop a now-unused
  `ExceptionNormaliser` import in the Android `Mushi.kt`.

## 0.7.0

### Minor Changes

- 506df78: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

### Patch Changes

- Updated dependencies [506df78]
  - @mushi-mushi/core@1.2.0

## 0.6.0

### Minor Changes

- 59627e2: Release the full SDK + closed-loop evolution backlog since v0.5.0
  (`cf27d81`, 2026-05-10). Covers headless SDK, QA Coverage Suite,
  rewards program, native 0.4.0 parity, closed-loop Phases 0–6, and
  operator UX hardening for beta users.

  ### Headless SDK (minor — core / web / react / react-native)

  `MushiTrigger` (React + React Native) and `MushiAttach` (React) — wrap
  any element or DOM selector to trigger the Mushi widget without the
  floating button. The matching `SdkInstallCard` in the console now
  generates copy/paste snippets for both patterns.

  ### QA Coverage Suite (minor — core / web)

  Automated user-story tests run on cron through Playwright, Browserbase,
  or Firecrawl. Ships with `qa_stories` / `qa_story_runs` /
  `qa_story_evidence` schema, the `qa-story-runner` edge function, a
  pluggable browser-provider abstraction, and the full admin UI
  (`QaCoveragePage` + `QaCoverageTile`).

  ### Rewards program (minor — core / web / react / react-native)

  End-user rewards across all layers: configurable point rules,
  GDPR export, Stripe Connect payouts (Enterprise-gated), multi-step
  quests, SDK activity batching + tier badges, MCP catalog tools
  (`list_top_contributors`, `award_bonus_points`, `set_tier`).

  ### Closed-loop evolution — CLI + MCP (minor)
  - **`mushi sync-lessons`** — pulls promoted lessons from
    `/v1/admin/lessons` and writes `.mushi/lessons.json` into the
    connected repo (supports `--dry-run` and `--json`). Designed for
    CI and scheduled refresh PRs.
  - **MCP** — `lessons.query(diff_text, max_tokens)` tool for
    token-budget-ranked lesson injection into agent / PR-review flows;
    expanded catalog surface for Migration Hub and closed-loop resources.

  ### Native parity (Capacitor minor; iOS/Android via Cocoapods/Maven)

  Capacitor re-exports `addBreadcrumb` / `getBreadcrumbs` and the 0.4.0
  native parity modules (BreadcrumbCollector, ProactiveDetector,
  PIIScrubber, ExceptionNormaliser). iOS/Android SDKs ship at 0.4.0 via
  native package managers — not npm.

  ### Hermes compatibility fix (react-native — patch within minor)

  `packages/react-native/src/provider.tsx` — replaced `new Function()` with
  dynamic `import()` (which Hermes 0.84 rejects with `SyntaxError`) with
  `require()` wrapped in `try/catch` for both `@react-native-community/netinfo`
  and `expo-sensors`. The `shake` and `network` auto-triggers now work correctly
  on all Hermes-based RN apps. Companion admin-console improvements:
  - `apps/admin/src/lib/frameworkDetect.ts` (new) — paste-your-`package.json`
    framework + monorepo detector (React, Vue, Svelte, RN/Expo/Capacitor,
    Angular, Vanilla; npm/yarn/pnpm workspaces, Turborepo, Nx, Lerna, Rush)
    with confidence scoring, ELI5 guidance, and Hermes version warnings.
  - `SdkInstallCard.tsx` — integrates the detector: framework tab is auto-
    selected and monorepo install guidance is surfaced on paste.
  - `McpPage.tsx` — collapsible monorepo detector panel for workspace-scoped
    `mushi-mcp` install guidance.
  - `ProjectsPage.tsx` — copyable `MUSHI_PROJECT_ID` chip under each project
    card (answers the #1 "where do I find my project ID?" support question).
  - `packages/mcp/src/index.ts` — actionable warning when `MUSHI_PROJECT_ID`
    is not set, with direct link to the console.

  ### Plugin packaging (patch)

  PR #98 fixed six plugin packages that shipped with `workspace:*`
  instead of `workspace:^`, which broke `npm install` for end users.

  ### Patch surfaces
  - `@mushi-mushi/{vue,svelte,angular}` — re-export headless trigger helpers.
  - `@mushi-mushi/plugin-sentry` — expanded inbound adapter surface.
  - `@mushi-mushi/plugin-sdk` — event schema extensions for rewards +
    experiment hooks.

  ### Server + admin (not in this npm release)

  The following ship via Supabase Edge Functions + admin deploy, not npm:
  - Closed-loop Phases 1–6: mistake clustering, releases + credits, PDCA
    iterate loop, contract drift walker, A/B experiments, anomaly detection,
    `/cost` panel.
  - Beta banner + structured project-create error UX + personal-org
    bootstrap on signup.
  - Seven new admin tabs: `/lessons`, `/releases`, `/iterate`, `/drift`,
    `/experiments`, `/anomalies`, `/cost`.
  - Docs: `closed-loop.mdx`, `EvolutionDiagram`, `LoopComparison`.
  - `SELF_HOSTED.md` updated with `mushi.edge_function_post()` cron
    patterns (replaces broken `current_setting('app.settings.*')` GUCs).

### Patch Changes

- Updated dependencies [59627e2]
  - @mushi-mushi/core@1.1.0

## 0.5.2

### Patch Changes

- Updated dependencies [84118af]
  - @mushi-mushi/core@1.0.0

## 0.5.1

### Patch Changes

- Updated dependencies [5e04203]
  - @mushi-mushi/core@0.9.0

## 0.5.0

### Minor Changes

- ef0036d: Ship SDK dogfood hardening and a two-way reporter channel.
  - Ignore Mushi's own config/report/notification requests in network capture and proactive API cascade detection.
  - Add `Mushi.diagnose()` for endpoint, CSP, widget, capture, runtime-config, and SDK-version health checks.
  - Send `sdkPackage` and `sdkVersion` with reports, expose `/v1/sdk/latest-version`, and surface outdated SDK state in the widget.
  - Add `widget.anchor`, deployment presets, privacy screenshot masks/blocks, screenshot removal, `setScreen()`, and normalized repro timelines.
  - Add reporter history/reply APIs so the widget can show report status, developer replies, and reporter responses.
  - Add Capacitor bottom-dock trigger inset presets.

### Patch Changes

- Updated dependencies [ef0036d]
  - @mushi-mushi/core@0.8.0

## 0.4.6

### Patch Changes

- 15462c8: Vendor updated iOS and Android native SDK sources with configurable native trigger insets and programmatic trigger visibility.
- Updated dependencies [15462c8]
  - @mushi-mushi/core@0.7.0

## 0.4.4

### Patch Changes

- Restore Capacitor 8 native compatibility by packaging the iOS and Android native SDK sources with the npm plugin, lowering Android support to minSdk 24, and removing the fragile remote SwiftPM branch dependency.

## 0.4.3

### Patch Changes

- b441c55: Fix runtime SDK config delivery and native mobile trigger behavior.
  - Add public SDK runtime config endpoints, admin persistence, cache headers,
    and typed runtime config support.
  - Let web capture modules follow runtime config changes after startup.
  - Add native user/metadata/category context wiring and harden mobile overlay
    lifecycle behavior.
  - Add Swift Package Manager support for the Capacitor iOS plugin.

- Updated dependencies [b441c55]
  - @mushi-mushi/core@0.5.1

## 0.4.2

### Patch Changes

- Updated dependencies [48858bb]
  - @mushi-mushi/core@0.5.0

## 0.4.1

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

## 0.4.0

### Minor Changes

- 71b2fe8: Full-PDCA dogfood hardening wave (2026-04-22).

  Web SDK:
  - New `@mushi-mushi/web/test-utils` entry-point exposing `triggerBug()`,
    `openReport()`, and `waitForQueueDrain()` for deterministic Playwright
    round-trips. Import from `@mushi-mushi/web/test-utils` — zero cost at
    runtime for production bundles.
  - Tightened size-limit budget to 15 KB gzipped (previously 30 KB
    uncompressed). No API changes.

  Core SDK:
  - No code changes; bumped for consistency with the `web` SDK so
    downstream frameworks pick up the new test-utils exports transitively.

  Framework SDKs (react / vue / svelte / angular / react-native /
  capacitor / node):
  - No code changes. Coupled minor bump so the workspace stays on a single
    MAJOR.MINOR track; patch-only drift across adapters has historically
    caused dependency-resolution confusion for customers.

  Launcher:
  - Rewired the Claude Code agent adapter behind the new
    `MUSHI_ENABLE_CLAUDE_CODE_AGENT=1` flag and wired it up to the local
    `claude` CLI (binary path overridable via `MUSHI_CLAUDE_CODE_BIN`).
    The README "Status" column now reflects "working — opt-in".

### Patch Changes

- Updated dependencies [71b2fe8]
  - @mushi-mushi/core@0.4.0

## 0.3.3

### Patch Changes

- 6e01dc7: Ship `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md` inside every published tarball, and enable npm provenance (sigstore-signed build attestation) for every publishable package. Both changes target package-health signals surfaced by Snyk (`security.snyk.io/package/npm/<name>`) and Socket (`socket.dev/npm/package/<name>`):
  - **Community files in-tarball.** Snyk and Socket only credit community signals when the files are shipped inside the npm tarball, not when they live at the monorepo root. A pre-commit guard (`scripts/sync-community-files.mjs --check`) and the `pnpm release` script now auto-sync from the canonical root copies to prevent drift.
  - **`publishConfig.provenance: true` everywhere.** The Release workflow already set `NPM_CONFIG_PROVENANCE=true` at the job level, but per-package `publishConfig` is the explicit signal Socket reads for its Supply Chain score. `@mushi-mushi/cli`, `create-mushi-mushi`, and `mushi-mushi` already had it; the remaining 20 publishable packages now match.
  - **`.github/FUNDING.yml`** points at GitHub Sponsors so the repo exposes a funding signal to scanners and the GitHub UI.

  No runtime behaviour changes. No breaking changes for consumers.

- Updated dependencies [6e01dc7]
  - @mushi-mushi/core@0.3.1

## 0.3.2

### Patch Changes

- Updated dependencies [81336e9]
  - @mushi-mushi/core@0.3.0

## 0.3.1

### Patch Changes

- fc5c58e: **One-command setup wizard + npm discoverability sweep.**
  - **`@mushi-mushi/cli` `0.3.0`**: New `mushi init` command — interactive wizard built on `@clack/prompts` that auto-detects framework (Next, Nuxt, SvelteKit, Angular, Expo, Capacitor, plain React/Vue/Svelte, vanilla), package manager (npm/pnpm/yarn/bun), installs the right SDK, writes env vars with the right prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`), warns when `.env.local` isn't gitignored, and prints the framework-specific snippet. Idempotent: never overwrites existing `MUSHI_*` env vars. Exposes new `./init` and `./detect` subpath exports for downstream packages.
  - **`mushi-mushi` `0.3.0` (NEW, unscoped)**: One-command launcher — `npx mushi-mushi` runs the wizard. Gives the SDK a single brand entry point on npm so users don't have to know to look under `@mushi-mushi/*` first.
  - **`create-mushi-mushi` `0.3.0` (NEW)**: `npm create mushi-mushi` — same wizard via the standard npm-create convention.
  - **All 16 published packages**: keyword sweep — every package now ships `mushi-mushi` plus its framework-specific terms (`react`, `next.js`, `vue`, `nuxt`, `svelte`, `sveltekit`, `angular`, `react-native`, `expo`, `capacitor`, `ionic`, etc.) plus product terms (`session-replay`, `screenshot`, `shake-to-report`, `sentry-companion`, `error-tracking`, `ai-triage`) for npm search ranking.
  - **All SDK READMEs**: discoverability cross-link header at the top — points users to the wizard and to every other framework SDK so people who land on `@mushi-mushi/react` can find `@mushi-mushi/vue` and vice-versa.
  - **Root README**: quick-start now leads with `npx mushi-mushi`, with the manual install path documented as the fallback. Packages table gains a row for the launcher.

- Updated dependencies [fc5c58e]
- Updated dependencies [41b6aa7]
  - @mushi-mushi/core@0.2.1

## 0.3.0

### Minor Changes

- 7567cee: # v0.8.0 — mobile parity, A2A discovery, SOC 2 readiness, residency, BYO storage, BYOK

  closes the platform-parity gap with the V5.3 whitepaper. Mobile gets
  first-class native SDKs, the public agent surface becomes A2A-discoverable,
  and customers gain the operational levers (residency, storage, keys, audit
  evidence) needed to run Mushi in regulated environments.

  This release is **non-breaking** for existing SDK consumers. New surface only.

  ## Highlights
  - **Native iOS SDK** (`MushiMushi`, SwiftPM + CocoaPods): shake-to-report
    widget, offline queue with SQLite-backed retry, automatic device context
    capture, screenshot capture via `UIGraphicsImageRenderer`, optional Sentry
    bridge for unified breadcrumbs, and a macOS GitHub Actions matrix.
    (V5.3 §2.18)
  - **Native Android SDK** (`dev.mushimushi:sdk`, Maven Central + AAR):
    feature-equivalent to the iOS SDK — shake detection via `SensorManager`,
    bottom-sheet capture UI, `OfflineQueue` with `WorkManager`-style retry,
    Sentry breadcrumb bridge, and Android CI. (V5.3 §2.18)
  - **Flutter SDK** (`mushi_mushi` on pub.dev): pure-Dart with platform
    channel bridges, `RepaintBoundary`-driven screenshot capture, shake
    detection via `sensors_plus`, and reuses the same offline-queue
    contract as the JS Core SDK. (V5.3 §2.18)
  - **Capacitor plugin** (`@mushi-mushi/capacitor`): web fallback delegates
    to `@mushi-mushi/core`; native iOS/Android delegate to the standalone
    native SDKs so a hybrid app gets the same shake/screenshot UX as a
    native app. (V5.3 §2.18)
  - **A2A Agent Card discovery**: public endpoints
    `GET /.well-known/agent-card` and `GET /v1/agent-card` advertise the
    Mushi agent's identity, skills, supported A2A versions, MCP transport
    details and auth requirements per the A2A protocol. Other agents can
    now negotiate with the Mushi platform without out-of-band config.
    (V5.3 §2.19)
  - **SOC 2 Type 1 readiness module**: new tables
    `project_retention_policies`, `data_subject_requests`, `soc2_evidence`,
    the `mushi_apply_retention()` and `mushi_rls_coverage_snapshot()`
    SECURITY DEFINER helpers, a nightly `soc2-evidence` Edge Function, and
    a new admin **Compliance** page that surfaces the latest control
    evidence (CC6.1, CC6.7, CC7.2, CC8.1, A1.2), DSAR queue, and per-table
    retention policies. (V5.3 §2.20)
  - **Data residency regions (US / EU / JP)**: opt-in pinning per project,
    cluster-aware `regionRouter` middleware that 307-redirects cross-region
    calls, an SDK-side `resolveRegionEndpoint` that primes a localStorage
    cache so subsequent calls go straight to the right cluster, and a
    public `region_routing` lookup table. The US cluster remains the
    catalog of record for project metadata. (V5.3 §2.21)
  - **BYO Storage abstraction** (`s3` / `r2` / `gcs` / `minio` / `supabase`):
    per-project `project_storage_settings`, a vault-backed credential model
    (no raw keys in DB), a zero-dependency `StorageAdapter` with inline
    SigV4 and GCS JWT signing, a healthcheck endpoint, and a new admin
    **Storage** page. Screenshots are now uploaded through the adapter
    end-to-end. (V5.3 §2.22)
  - **BYOK Anthropic / OpenAI keys end-to-end**: `resolveLlmKey` now
    flows through `fast-filter`, `classify-report` (text + vision), and
    `judge-batch`. Every LLM invocation records `key_source` (`byok`
    vs `env`) for billing reconciliation and SOC 2 evidence. New admin
    endpoints `GET / PUT / DELETE /v1/admin/byok/:provider` write keys
    to Supabase Vault via SECURITY DEFINER `vault_store_secret`, never
    to plain DB columns. New **Settings → LLM Keys** panel exposes
    rotation, clearing, and last-used timestamps with `…<last4>` hints.
    (V5.3 §2.23)

  ## Migrations included

  `20260418001300_soc2_readiness`, `20260418001400_data_residency`,
  `20260418001500_byo_storage`, `20260418001600_byok_key_source`.

  ## New packages
  - `@mushi-mushi/capacitor@0.3.0` — Capacitor plugin published to npm.
  - `MushiMushi` (iOS) — published to CocoaPods + SwiftPM.
  - `dev.mushimushi:sdk` (Android) — published to Maven Central.
  - `mushi_mushi` (Flutter) — published to pub.dev.

  ## Breaking changes

  None.

  ## Operator notes
  - **Region rollout**: a single-region deploy continues to work unchanged.
    To enable EU/JP, deploy a sibling Supabase project per region, set
    `MUSHI_REGION` on each Edge Function deployment, and CNAME
    `eu.api.mushimushi.dev` / `jp.api.mushimushi.dev` to the corresponding
    cluster. SDKs auto-discover via `/v1/region/resolve` — no SDK upgrade
    required for old clients (they just won't get the redirect optimization).
  - **BYO Storage**: secrets MUST be loaded into Supabase Vault before being
    referenced from `project_storage_settings`. The settings table only
    stores the _vault entry name_; misconfiguration falls back to the
    cluster default Supabase bucket and surfaces in the storage healthcheck
    as `degraded` rather than failing reports.
  - **BYOK**: rotating a key is non-destructive — the old vault entry is
    overwritten and the next LLM call picks up the new value within one
    second (settings cache TTL). To force every node to drop its cached
    resolution, the admin UI's **Clear** button issues a Vault delete plus
    a settings upsert that nulls the ref column.
  - **SOC 2**: the nightly evidence sweep and retention sweep are scheduled
    via `pg_cron`. Verify both jobs are active with
    `SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'soc2-%' OR jobname LIKE 'mushi-%';`.
  - **A2A Agent Card** is intentionally public (no auth) so peer agents can
    discover Mushi. It advertises auth requirements but never the keys
    themselves.

### Patch Changes

- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
- Updated dependencies [7567cee]
  - @mushi-mushi/core@0.2.0
