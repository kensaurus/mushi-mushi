# Trust and focus, Q4 2026 (ADR 0075) — `IN_PROGRESS`

Started 2026-11-30 from an outside review of the console (181 screens), the repository, npm and five competing products. Decisions: [ADR 0075](../adr/0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md). This file is the checklist; tick an item only with its evidence (PR, command, or live check).

## What the review got right and wrong (checked 2026-11-30)

- **Right:**
  - the fix loop opens far more PRs than anyone merges;
  - machine guesses carry a Fix button;
  - the product has seven descriptions;
  - free diagnoses are 50 in one place and 300 in another;
  - self-hosting is listed under Enterprise;
  - fourteen numbers disagree between pages.
- **Wrong, or already handled:**
  - operator pages are enforced on the server (all users: `requireSuperAdmin`; growth: `requireOperator`; ops: per organisation);
  - SQL runs through `execute_readonly_query`, sanitised, limited to the caller's projects and rate-limited;
  - untrusted report text is fenced in fix review and in the MCP tools.
- **Not captured by the review:** mobile, sign-up, an empty account. Capture these before redesigning the core ring.

## Week 1: tell the truth and tidy (batch 1)

- [x] **D2.** The bug page shows the diagnosis wherever one exists (the same source as the preview drawer). Shipped in #1273 (merged 2026-11-30).
- [x] **B1.** No Fix button on machine guesses: only person-reported or high-confidence bugs get one. Shipped in #1273 (merged 2026-11-30).
- [x] One free-tier number everywhere, the one the server enforces. Shipped in #1273 (merged 2026-11-30).
- [x] Enterprise says "Managed in your cloud account". Self-hosting is free. Shipped in #1273 (merged 2026-11-30).
- [x] The install snippet has the key filled in (or mints and fills one). Shipped in #1273 (merged 2026-11-30).
- [x] The MCP snippet is not pinned to a patch version. Shipped in #1273 (merged 2026-11-30).
- [x] Automatic fixes stop at 5 open Mushi PRs per project, and pause while the default branch is mostly red. Shipped in #1273 (merged 2026-11-30).
- [x] `docs/templates/ux-native/capacitor-cdp-capture.mjs`: capture every screen of a Capacitor app with one command. Shipped in #1273 (merged 2026-11-30).
- [x] ADR 0075 and this plan. Shipped in #1273 (merged 2026-11-30).
- [x] The console title drops "for Software Teams" and uses the one sentence. Shipped in #1273 (merged 2026-11-30).
- [ ] **Own batch (needs a package release):** the one sentence becomes `MUSHI_TAGLINE_V2` in `packages/brand`, so the README hero, VOICE.md, VISION.md, npm descriptions, docs JSON-LD and directories follow; update `check-tagline-consistency.mjs` and `check-positioning-consistency.mjs` in the same PR, with changesets. Done in batch 2 (`b2/release`, ships with its PR); the OG card (`node scripts/gen-og-card.mjs --html`) still needs a render in a stored-profile browser.
- [x] Unpublish the test bounty listing in the live tester marketplace (reversible flag, not a delete). Done 2026-11-30 in prod: `published_apps` slug `demo-app` set to `visibility='paused'`, `paused_at` stamped (the product's own pause; "publish" restores it). Its 5 bounties are untouched.
- [x] The live "Mushi Mushi" marketplace listing uses the one sentence. Done 2026-11-30 in prod. It was: tagline "AI-powered bug hunting for dev teams", description "Test your app with real testers and get AI-analyzed bug reports directly to your Sentry inbox."
- [x] Sentry: **keep the import** (decided 2026-11-30 on data). In glot.it's last 30 days Sentry sent 78 reports with 8 dismissed (10%). The noise the review blamed on Sentry is the code audit: 393 reports, 136 dismissed (35%), against 1 report from a person. Sentry's rage-click guesses (9) lose their Fix button in batch 1. The webhook-secret banner stays until the owner pastes the secret from Sentry's internal integration (Settings → Integrations → Sentry): an owner credential.
- [x] **Code-audit findings are machine guesses**: they go to Signals (weeks 2–4), not Bugs, and are never counted as diagnoses. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] Inbound links are tagged, checked 2026-11-30: the widget's "Powered by" link carries `utm_source=widget&utm_medium=powered-by&ref=<app>` (`packages/web/src/widget-helpers.ts`), and the README links carry `?src=github-readme`.
- [ ] Find why 78 of 94 views read "source unknown" on Growth even though the widget link is tagged: the landing and docs visit recorder probably drops `utm_*` (or `ref`) on the redirect, or reads only `src`. Weeks 2–4.
  - Found 2026-11-30 (branch `b2/b2-brand`, not yet merged): nothing was dropped. `landing_page_views_daily` had 13 views with `src=widget`. The unknown rows had no tag and no referrer: 19 were `/mushi-mushi/admin/version.txt` (a file the docs 404 page rendered for), and the rest cannot be told apart from direct visits (no visit id; about 14 were `/`). The beacon also sent the referrer on the first page only, so later pages of a referred visit lost it.
  - Fix: the referrer rides on every page of the visit; a bare `ref=` attributes (widget hash → `widget`); file paths are not counted (beacon and server); `gtm_daily_scorecard` labels untagged views `ref:<host>` (migration `20261130173000`). Forward-only, so the old rows stay "unknown". Tick after the deploy and a week of new rows.

## Weeks 2–4: the core loop

- [x] One state per bug, computed on the server; a one-line header and one main button on the bug page (ADR 0075 §4). Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] "Proposed fix" is written from the diff; the agent log goes behind "Show agent log" (bug page and Fixes rows). Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] One PR per bug: retries reuse the branch, branch names are short (`mushi/fix-<6>`), and superseded PRs close themselves. Drain the 189 old fix branches. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01. Old fix PRs: 61 open, 29 of them over 14 days old with CI failing or missing; they are closed through the console clean-up (ADR 0051), branches kept.
- [x] Stop after one failed attempt on a low-confidence bug. Add a size guard (files or lines over a bar become "too large, here is a plan"). Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] Signals tab for behaviour guesses. SDK tap filters: text selection, triple-clicks, scroll regions, steppers and audio play buttons. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
  - Built on branch `b2/b2-signals` (2026-11-30, not yet merged). A guess is a code-audit finding or a Sentry rage/dead click (`reports.lane`, migration `20261130200000_report_signals.sql`). Other checks stay bugs for now: site watch, site audit, known vulnerabilities, library updates, skill runs, fresh eyes and the UX scorecard. A vulnerability must not expire out of sight. Decide the rest on data.
- [x] Count diagnoses only for person-reported or confirmed bugs. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
  - Same branch: a guess stops at the quick check and is never metered; promoting it runs the full diagnosis, which counts. In the 30 days to 2026-11-30, 14 of 59 metered diagnoses were rage-click guesses.
- [x] Fixes absorbs Pipeline, Pull requests, To-do and Timeline into one merge queue. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] One query per number for the fourteen disagreeing numbers, starting with "needs you". Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] The checker is called "Review" everywhere a user reads it. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.

## Weeks 5–8: the first ten minutes, and MCP

- [ ] A browser demo on a read-only public project (core ring only); the README badge and landing page point at it.
- [ ] The new-account flow: one screen, one command with the key filled in, a "Lovable or Bolt" tab, and a wizard that ends in the user's own app with "report something now".
- [x] Activation A1 to A3 on new accounts. Median minutes from sign-up to A1 on Home. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [x] One labelled sample bug in every new project. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [ ] Capture the empty-account console (every core page, no data) on desktop and mobile, and review it.
- [x] MCP core toolset (about 12) as the `MUSHI_FEATURES` default; `find_tools` / `enable_toolset` for the rest. One server for all projects (project from the git remote). Per-tool call logs. Shipped in #1276 (merged 2026-12-01); checked live in the console walk of 2026-12-01.
- [ ] Ground truth for diagnosis accuracy: did the merged human-approved diff change the file the diagnosis named?
- [ ] **Owner-gated:** Watch five builders install it, live, saying nothing; fix where each one stops.

## After that: split and grow

- [ ] Labs off by default for new projects, each with a use counter. The operator ring leaves the product docs (about 74 console docs pages become about 10).
- [ ] A release train: an SDK minor every two weeks, GitHub Releases, MCP 1.0 once the core names are frozen. The "Latest SDK" header shows only for security fixes or when a project is 30+ days behind.
- [ ] An API reference (OpenAPI) for the endpoints the SDK and the core MCP tools use, on a branded API address.
- [ ] Widget privacy defaults (mask inputs, strip auth headers) and a "What the widget collects" page.
- [ ] Stale-key cleanup: CLI keys expire after 30 idle days, plus a "Revoke stale keys" action.
- [ ] Two install stories: a script tag, or `npx mushi-mushi`. Split the wizard from the library name.
- [ ] **Owner-gated:** Reach, only after A1 under ten minutes for five watched strangers: weekly proof posts from the owner's apps, comparison pages, a 20-second README clip, Zenn/Qiita, then the launches.
- [ ] **One-click capture:** the local worker (ADR 0048) takes a "capture" job, boots the device pool, runs the capture template and uploads to Screens. Superseded 2026-11-30 by the console buttons (ADR 0075 amendments): "Check my website" and "Set up automatic captures".

## Batch 4: the console walk of 2026-12-01

The owner's live walk (console v0.1.763) found 15 wrong statements, 9 blocked flows, 16 unclear ones and 17 numbers that disagree. Batch 4 (`b4/release`) answers them; tick each row only after the deploy is walked again.

- [ ] Fixes shipped inside a release PR count as merged ("Shipped in #N"), with a dry-run backfill (`ci-sync` `{"release_ships":{}}`).
- [ ] One status line and one main button on a bug page; guesses get no fix attempt; Promote keeps a diagnosis (Classified).
- [ ] Code-audit findings read "Code audit", count no people, rank below person-reported bugs in Fix first.
- [ ] Clean up: one confirm for owners, sticky bar, 200 per run, a reason per kept row, the card follows the run.
- [ ] Counts follow the list: test and sample reports in no count; tab and severity chips count the filtered rows.
- [ ] Website checks run on the server (pg_cron tick + background loop) and survive leaving the page; Overview keeps the last finished check.
- [ ] Captures wait for the page; a page that never loads is "did not finish loading" and is not scored.
- [ ] Same-version differences are review noise, not change; the Timeline lists only moves across versions.
- [ ] Text extraction keeps word spaces; findings in English; one severity per cause; "Seen on N" lists the N.
- [ ] Capture PR card persists; app id read from the repo; pick two checks and compare them.
- [ ] One meaning per number for the 17 numbers; "Needs you" means bugs only; one name ("check", "typical score").

## Measures

| Measure | 2026-11-30 | Target |
|---|---|---|
| Sign-ups reaching A1 the same day | not counted | 5 of 10 |
| Median minutes, sign-up to first diagnosed report | unknown | under 10 |
| Fix PRs merged ÷ opened, 30 days | about 8% | 50% |
| Mushi PRs open and waiting | 44 | 5 or fewer |
| Bugs dismissed | 31% | under 10% |
| Screens a normal account can reach | 181 | about 12 |
| MCP tools on by default | 145 | about 12 |
| Numbers that disagree between pages | 14 | 0 |
