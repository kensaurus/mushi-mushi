# 0112. Score a fix's screens on its own branch, against its own base

Status: Accepted 2026-12-04 by team-lead (Claude) under the owner's delegation
("hold AI fixes that make design worse"; "proceed and decide and approve all
for me").
Date: 2026-12-04

Amends: ADR [0102](0102-quality-gate-and-rollback-for-ai-made-fixes.md) (the
screens check compares a fix with its own base, never another run of the app;
the default hold line is 2 points). Uses ADR
[0110](0110-screens-checks-signed-in-pages-on-your-own-computer.md) (the
worker's web capture, its test-account grant) and ADR
[0079](0079-screens-captures-run-on-your-own-computer.md) (a worker key uploads
only the capture it claimed). Related: ADR [0072](0072-iteration-timeline-pinned-baselines-and-score-cache.md)
(the score cache), ADR [0048](0048-local-workers.md) (local workers).

Code: `_shared/screen-pair.ts` (the verdict), `_shared/screen-pair-db.ts` (the
pair), `_shared/branch-capture.ts` and `branch-capture-queue.ts` (the plan and
queue), `api/routes/work-capture.ts` (the claim), `api/routes/quality-gate.ts`
(Score this fix's screens, serve command, standing grant),
`api/routes/ux-scorecard.ts` (`confirm`, exclusions), CLI
`worker/branch-capture.ts`, mushi-ux `upload --confirm-changed`, console
`FixQualityPanel`, `FixRowView`, `QualityGateSettings`. Migration
`20261204710000_branch_screen_scores.sql`.

## Context

The owner's worry: cheaper models make the app's design worse, and Mushi should
catch it before it ships. ADR 0102's screens check could only compare a fix's
head against "the latest earlier score of the same page from any other run",
matched by branch name. Nothing captured a fix's branch, so the check never
fired; and once something did, one fix's branch run would have become another
fix's baseline.

Live data (2026-12-04, read-only) on how much the judge moves when nothing
changed: 54 same-page pairs scored within 6 hours, scores 3 to 9: mean change
0.61, p90 1.7, max 3; 44% changed by 1 or more, 11% by 2 or more. Two checks
of one TWM build: mean 0.48, max 3. A 1-point hold line would hold about half
of the pages a fix did not touch.

## Decision

- **A pair, not a history.** When a fix changes screens and its head has no
  capture, the gate queues one run (`current_progress.kind = 'branch_capture'`,
  one per fix and head). A local worker of the app with the bubblewrap sandbox
  (`takes: screens_branch`) fetches the fix's head and its base branch,
  checks out the merge-base and the head, and for each one, in the sandbox
  with no secrets, installs, starts the app with the app's **serve command**
  on a loopback port, and takes the same pages with mushi-ux in the same
  sandbox. Both sides go into the one run as `/__base__<path>` and
  `/__head__<path>`: same computer, same browser size, same judge, exact
  commits. The gate reads that pair by fix and head (screen-pair-db.ts).
- **Pages:** the start page, the routes the diff defines (Next.js app and
  pages routers), known pages its file names name, then the most visited, 8
  at most.
- **Noise is handled, not hoped away.**
  - A page whose settled picture is the same on both sides is never compared
    on its scores (the score cache gives it the same verdict anyway).
  - A changed page holds the fix only when its score fell by the app's hold
    line (**2 by default**, above the noise's p90) on **two judgments of each
    side**, averaged. The worker asks for the second judgment of every
    changed pair before the run closes (`confirm: true`, never the cache,
    kept in `ux_surfaces.score_confirm`).
  - A page that loaded on the base and not on the head holds at once.
  - The result shows the noise band: "noise ±0.5, held at a drop of 2".
- **Not compared is never a pass.** No base, not scored, a base that did not
  load (the sandbox has no secrets), or a page behind a sign-in the capture
  did not have: each page is listed as Not checked with its reason, and the
  screens check asks a person (Needs you). The panel says "4 of 6 pages
  compared · 2 need a sign-in".
- **Sign-in.** Automatic captures run signed out (default). Two ways to sign
  in with the app's own test accounts, on the app's own worker only:
  - **Score this fix's screens** on the fix: the presser's grant, as ADR 0110
    (an owner's or admin's own computer, within 2 hours);
  - the **standing grant** in Quality gate settings: off by default, an owner
    turns it on with a reason, for 7 to 30 days, written with its audit row;
    Revoke stops new captures from signing in at once.
- **Serve command** per app (`npm run dev -- --port {port}`). Without one,
  nothing is queued and the fix says which setting to fill.
- **One line on the fix row:** "Screens: 7 → 5 on /settings (held)".
- A branch capture is never a Screens check (not the headline, not in the
  list, not a partial) and files no report.

## Consequences

- "Hold when the design gets worse" can fire: on a confirmed drop or a page
  that stopped loading, the fix is held with the page and both scores.
- Each UI fix costs two captures and up to 3 judge calls per changed page
  (reserved up front). Unchanged pages cost nothing (the cache).
- Apps whose pages need a backend render broken in the sandbox on both
  sides: those pages are Not checked, honestly, and a person looks. Allowing
  more hosts (`sandboxAllowHosts`) or a test backend is the app owner's call.
- A worker without the bubblewrap sandbox never takes a branch capture: the
  branch is AI-written code.

Rejected:
- Comparing with the app's latest Screens check: different machine, build,
  data and time; it was the old rule and could not tell a fix's change from
  drift.
- Serving the branch with the app's `.env` (as the studio does): untrusted
  code next to secrets.
- A 1-point hold line: about half of untouched pages would hold.
- One judgment per side: a single −1 to −3 happens with no code change.
