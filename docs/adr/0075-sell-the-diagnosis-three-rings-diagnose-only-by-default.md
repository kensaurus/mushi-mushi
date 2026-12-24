# 0075. Sell the diagnosis: one sentence, three rings, diagnose-only by default

Status: Accepted (owner 2026-11-30, "decide everything for me thoroughly"); amended 2026-12-06 (§6) and 2026-12-08 (§10, A1). The 0.8 confidence threshold behind "confident diagnoses" (§5–§7) is superseded by [0134](0134-fix-offers-follow-what-shipped.md). Supersedes the category in [0058](0058-one-stop-platform-to-enhance-vibe-coded-apps.md). Amends [0069](0069-builder-console-is-the-fix-loop.md) (the core ring keeps its sidebar, Screens included) and [0073](0073-native-ux-captures-and-project-personas.md) (how screens are captured).
Date: 2026-11-30

## Context

An outside review of the hosted console (181 screens, v0.1.756), together with the repository, npm, the docs and five competing products, found one cause behind three symptoms: few people find Mushi, few use it, and the console is hard. Mushi grew as the owner's operating system for ten apps, and the product a stranger would adopt is buried inside it.

The evidence, from the owner's own console:
- **Reach.** 5 sign-ups in 8 weeks, 2 SDK installs and 0 activations.
- **The fix loop.** 73 fix PRs opened against 6 merged in a week, with 44 stuck. The grader disagreed with 46 of 51 diagnoses.
- **Machine guesses with a Fix button.** 31% of bugs were dismissed, and rage-tap guesses each carried a red Fix button.
- **Seven descriptions** of the product across GitHub, npm, the landing page and the console.
- **Prices disagree.** The README says 50 free diagnoses; everything else says 300. Self-hosting appeared under Enterprise from $499.

Meanwhile Sentry, Marker.io, Userback, Jam and Gleap all connected bug reports to coding agents over MCP in 2026. "Report to agent" is no longer a difference.

Checked before deciding (2026-11-30, in code):
- The operator pages the review worried about are enforced on the server. All users: `requireSuperAdmin`. Growth: `requireOperator`. Ops: scoped to the caller's own organisation.
- Natural-language and raw SQL go through `execute_readonly_query`. They are sanitised against a table allowlist, limited to the caller's projects and rate-limited to 60 an hour.
- Untrusted report text is fenced in fix review and in 60 MCP tools.

## Decision

1. **One sentence, everywhere.** "The bug button for apps built with AI. A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source." GitHub, npm, the landing page, the console title, the docs home and every directory use it. The other six descriptions retire.
2. **Audience: the solo builder with an AI editor first, the no-code builder second.** Teams come later. The product is the diagnosis; the free site check is a way in, labelled as one.
3. **Three rings.**
   - **Core**, for everyone: Home, Bugs, the bug page, Screens, Fixes, Connect and Settings.
   - **Labs**, off by default per project: Code map, the checks and audit suite, tester rewards, voice, the cluster map, experiments and research. Each Lab gets a use counter; one that no other account uses for 90 days leaves the product.
   - **Operator**, staff only, enforced on the server (already true; kept and tested): the portfolio, ops, growth, users, providers, CI runners, health, grading, prompts, jobs, SQL, content checks, releases and payments.
4. **One status per bug**, computed in one place on the server:
   - New, Diagnosed, Needs you, Drafting, Ready to review, Fix failed, Merged, Live and Closed;
   - one line and one main button for each;
   - "Proposed fix" is three sentences written from the diff, with the raw agent log behind a link;
   - the checker has one name: **Review**.
5. **Autonomy is a dial, and new projects start at "Diagnose only".** The settings are: Diagnose only, Draft a fix when I ask, and Draft fixes for confident diagnoses. Existing projects keep their setting. Nothing merges without a person, unless that person turned on "Decide for me" for the project: then Mushi may queue the merges it would otherwise ask about. It is off by default, and the dial shows it.
6. **Brakes on automatic fixes:**
   - at most 5 open Mushi PRs per project;
   - a pause while the default branch's required check is mostly red;
   - one PR per bug, with retries reusing its branch. Amended 2026-12-07 (MB-007): a retry builds on the open PR's head, so commits already there stay. Mushi's own fixer had rebuilt the branch's files from the base, which dropped every file only the earlier attempt, or a person, had changed. A branch with an open PR is never reset to the base; a branch that moved while the fix was written is refused;
   - for a low-confidence bug, stop after the first failed attempt and ask;
   - a size guard that turns an oversized draft into a plan to split.
7. **People's reports and machine guesses are separate.**
   - A person's report goes to Bugs and is diagnosed at once.
   - Thrown errors are grouped by cause and promoted when they repeat.
   - Behaviour guesses (rage taps, dead clicks) go to Signals, with no Fix button, and expire after 14 days.
   - Only person-reported or confirmed bugs count as diagnoses. Nobody pays for a guess.
8. **MCP: a core toolset of about twelve tools by default; one server for all projects**, with the project as a parameter. Other tools load on request. Calls are logged per tool. A tool no other account calls for 90 days leaves the default set.
9. **The open-source story is plain.**
   - Self-hosting the open-source server is free; you pay your AI provider and your Supabase.
   - Enterprise sells "Managed in your cloud account", never "self-hosted".
   - The free tier is one number everywhere: the one the server enforces.
   - Licences: the SDKs, CLI and MCP server are MIT, so using them in a closed app carries no AGPL duty; the server is AGPL; `ee/` is commercial.
10. **Activation is three steps, measured on new accounts:**
    - A1, your own report is diagnosed in the first session;
    - A2, the first report from someone else;
    - A3, the first merged fix.
    The headline measure is median minutes from sign-up to A1, with a target under 10. A browser demo on a read-only public project is the no-sign-up path; the Cursor one-click is the second step.
11. **Screens are captured by a command, not a device farm.**
    - `docs/templates/ux-native/capacitor-cdp-capture.mjs` captures every route of a Capacitor (WebView) app on an emulator, with real text from the page. It dedupes by picture and by landing path, and writes the folder the Screens page takes.
    - A Windows-side capture runner is rejected for now. The overseas CI distro has no `/dev/kvm`, and a new runner is standing infrastructure for one owner.
    - The route to a true one-click button is the local-worker lane ([0048](0048-local-workers.md)) picking up a "capture" job, recorded in the execplan.

### 2026-11-30 amendments

- **§11, screens come from the console.** The owner asked that everything on Screens works from the console, with no script. A website is checked from its address with one button ("Check my website"): Mushi finds the pages, takes the pictures and reviews them. A phone app gets "Set up automatic captures", which opens a pull request adding a capture job to the app's repo, and "Capture now", which runs it. Dropping a folder stays as the fallback. Each check records the app version, build, OTA, commit, device and capture time.
- **The Screens score was corrected** (see [0067](0067-ux-scorecard-scores-pages-on-a-written-rubric.md), 2026-11-30 corrections): a measurement that was not taken no longer counts as a failure, duplicate screens are set aside, and two checks are compared screen by screen only when they come from the same platform and screen size.

### 2026-12-01 amendment (§7, by [0076](0076-sentry-intake-tenant-guard-verdicts-and-noise.md))

- Signals now also include Sentry issues that intake files with a `signal_kind`. Not all of them are guesses; they are what the project's Sentry settings keep out of Bugs:
  - web vitals ("Poor INP", "Poor LCP", "Poor CLS" and so on), on by default per project;
  - titles the project names as noise;
  - issues under the project's event or user minimum. These become bugs, and are diagnosed, once Sentry shows they reached it.
- They behave like every signal: no Fix button, no diagnosis or plan count until promoted, gone after 14 days. They use the same lane, the same Signals tab (the row names the setting that filed it) and the same promotion (`_shared/signal-promote.ts`).

### 2026-12-06 amendment (§6, public reports wait for the team; ring 0 first, by [0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md))

- A report that came through the app's public channel (`reports.source` widget or sdk, or no source) is never sent to a coding agent on Mushi's own: not by the automatic fix gate, not by a lane picking work, not by the Cursor plugin on `report.classified`. It waits until a member clicks Fix it, queues it or promotes it. Reports from Sentry, checks, the CLI and the API are unchanged.
- Why: anyone who loads an app holds its public SDK key, and a report's words reach the agent's prompt. A confident diagnosis says the cause is clear, not that the request is the owner's. GitHub's coding agent likewise never presents comments from people without write access to the agent.
- The console's own test sample counts as public: it is stored as a widget report, and waiting for a click costs its owner nothing. Only the console's server-side test route may mark a report as that sample; the mark is dropped from reports sent with an SDK key.
- It ships behind the release flag `public_reports_wait` (stage `ring0`, `_shared/rollout-flags.ts`), so it reaches apps in early access first and everyone after at least 24 hours and a reviewed PR. The brake is named `public_report`.
- **2026-12-24:** it is on for every app and the flag is gone. The rule only holds, so it needs no switch of its own: a member's click still starts the fix.

### 2026-12-08 amendment (§10, A1 means your own app; lead, owner delegation)

- **A1 is the first diagnosis of the person's own app**: a finding from the free check of their site, claimed into the account, or a report sent from their app. The console's pre-written sample (`FirstDiagnosisScreen`, "the explanation is pre-written") shows what a diagnosis looks like. It is a separate, labelled step and never counts as A1.
- Why: measured on 2026-12-06, every outside sign-up reached the sample in under 1.5 minutes. None of the 7 outside projects ever had the SDK seen on a deployed site, and none received a report from a real user. A sample that is the same for everyone says nothing about whether Mushi works on your app, so it cannot predict who stays (activation must be validated against retention; PostHog, "How we found our activation metric").
- The headline measure stays median minutes from sign-up to A1, target under 10, now counted on own-app diagnoses only. The launch gate (five watched strangers reach A1 in under ten minutes) uses the same definition.
- Internal sign-ups (Mushi's QA mailbox, an operator's plus-alias) never count toward A1–A3 (`20261208090000_internal_signups_leave_company_counts.sql`).

## Rejected

- **Keeping "one place to improve AI-built apps" (0058).** True of the owner's use, but it explains nothing to a stranger and competes with everyone.
- **Removing the operator pages.** The owner runs ten apps on them. They stay, gated on the server, off the product's navigation and docs.
- **Auto-fix on by default.** On the owner's own numbers it opens far more PRs than anyone merges.
- **A paid launch (Hacker News, Product Hunt) now.** Wait until five watched strangers reach A1 in under ten minutes.

## Consequences

- The work is ordered in `docs/execplans/trust-and-focus-2026-q4.md`, a checklist that later sessions carry on.
- Week 1 ships first: the diagnosis shown wherever it exists, no Fix button on guesses, pricing truth, the key filled into the install snippet, MCP not pinned to a patch, the fix brakes, the capture template and this record.
- Copy that names a "QA platform", "friction intelligence", "PDCA", "companion to Sentry" or "for Software Teams" is retired as each surface is touched.

### 2026-12-06 amendment (§3, the Lab use counter exists now)

- The console sends `route_viewed` once per route pattern per day per browser (`apps/admin/src/lib/routeViews.ts`).
  - It is limited to people: a browser driven by automation sends nothing.
  - It sends the pattern only: `/reports/:id`, never an id, a slug or a query.
  - It goes through the self project's product events, so the SDK's opt-outs apply.
  - It is the use counter §3 asked for.
- A Lab whose pages get no human `route_viewed` for 90 days is a delete candidate.
  - For a Lab hidden from the sidebar (`hiddenWhenOff`, ADR 0027 amendment of the same date), the 90 days start on the day it was hidden.
- Delete in two steps: hide the page in one release, then remove its code in the next. Self-hosted installs report no usage.

### 2026-12-11 amendment (§7, review r7 S3; lead, on the owner's delegation)

A signal still leaves the Signals tab 14 days after it arrived; nothing about that changes. The tab now adds up what left. For each cause (the same report group, else the same headline in the same app, and the same kind), it shows how many of the last 30 days a new signal arrived on, when it first and most recently arrived, whether it is still on the list, and how the others left (past their 14 days, dismissed by a person, cleared by Mushi Mushi's own clean-up, promoted). Rows that already left count, so a weak signal that keeps coming back rises to the top instead of looking new each time. Counts and words only: no likelihood until one is calibrated (ADR 0133). A Sentry issue counts once, on the day it arrived. A code-audit finding held over the open cap is not counted. A plan or override that keeps reports for fewer than 30 days shortens the window. The tab also says, per source, whether it is collected (and what it needs), collecting with none found, or could not be read; an empty list never stands for all three.

### 2026-12-14 amendment (§4, the status as one sentence; Proposed)

Status: **Proposed**, from the owner's North Star spec 2026-12-14 (R3, G2), awaiting owner
acceptance.

The bug's one status reads as one sentence. It is the state's words, then what happened to its
fix PR, for example "Diagnosed · fix PR #1442 closed, not merged" or "Live since 7 Dec · fix PR
#1442 merged". The state and its words stay the server's (`bug_state`). The clause comes from the
fix attempt the page shows. A PR folded into a batch uses the fix trail's own words, and never
reads "closed, not merged". There is no clause in two cases:

- while a fix is being drafted;
- when the reopened history already names that PR.

The line and the one main button are unchanged. Code: `apps/admin/src/lib/statusSentence.ts`. The
sentence is a bug state, not a check status, so ADR 0118's four words do not apply to it. The
comprehension guard still runs on the bar (`BugStateBar.test.tsx`).

### 2026-12-14 amendment (§7, from the owner's North Star UI spec 2026-12-14, §3.5; Proposed, awaiting owner acceptance)

- A signal still leaves the Signals tab 14 days after it arrived; nothing about that changes.
- **Source cards.** Each source is a card that says Collecting or Not run yet, in the did-not-run vocabulary of `_shared/check-outcome.ts` (G5). It never says Failed: nothing stores a failed run for these sources. "Could not read" is Mushi Mushi's own read, also not a failure of the source, and the code audit's "cannot tell whether it ran" stays its own words. "N of M sessions seen" is shown only for the web SDK, the one source that knows which sessions it watched.
- **30 days per screen.** Below the list, one row per screen with one cell per day, in the viewer's days (`_shared/signal-heat.ts`, GET /v1/admin/signals/heat):
  - a day is **measured** only when a visit started on that screen in a web SDK that counts rage clicks (1.47+, bots excluded);
  - a Sentry signal colours its day, but a quiet Sentry day is never "measured, none";
  - dashed = not measured, grey = measured with none, light amber = 1–2 signals, dark amber = 3 or more;
  - the row counts "N of 30 days", never a percentage.
- **No table needed.** Every guess that arrived counts its day, including those that expired, were dismissed or were promoted: `mushi.expire_signals` only stamps `signal_expired_at`, so the report rows stay. Measured on 2026-12-14: no app has a retention policy (default 365 days). A retention policy shorter than 30 days shortens the strip, as it does "Keeps coming back".
- **Rows that are not screens.** Code-audit findings name files, not screens, so they get their own row, never measured. So do guesses with no page address.

