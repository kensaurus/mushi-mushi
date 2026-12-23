# 0102. A quality gate names the model behind every AI fix, holds what makes screens worse, and rolls fixes and releases back from the console

Status: Accepted 2026-12-04 by team-lead (Claude) under the owner's delegation
("proceed and decide and approve all for me based on your smart intelligence
and /research").
Date: 2026-12-04

Amends: ADR [0055](0055-decide-for-me.md) ("Decide for me" queues only what
this gate lets ship) and ADR [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md)
(a verified merge also needs the gate; "Revert this fix" reuses its revert
PR). Related: ADR [0093](0093-identity-controls.md) (agent commit identity,
which gains a `Mushi-Model` trailer), ADR [0044](0044-release-trains-batch-approved-fixes.md)
(release trains, which gain "Roll back"), ADR [0067](0067-ux-scorecard-scores-pages-on-a-written-rubric.md) (UX
scorecards, whose 0–10 screen scores this gate compares), ADR
[0053](0053-fresh-eyes-runs-may-sign-up.md) (first-time user tests).

Code: `_shared/quality-gate.ts` (pure: checks and verdict),
`_shared/quality-gate-risk.ts` (pure: the risk rules for changed files),
`_shared/quality-gate-db.ts` (gather, evaluate, store, approve),
`_shared/quality-rollback.ts` + `quality-rollback-github.ts` (revert a fix,
roll back a release), `_shared/auto-decide.ts` (`gateQueue`),
`merge-queue/auto-decide.ts` and `merge-queue/index.ts`,
`fix-verifier/index.ts` (`liveQualityGate`), `api/routes/quality-gate.ts`
(api-more), `api/routes/work.ts` (claim model), CLI
`commands/agent-identity.ts` and `worker/daemon.ts` (`Mushi-Model`), console
`lib/qualityGate.ts`, `components/fixes/FixQualityPanel.tsx`,
`QualityGateSettings.tsx`, `ReleaseRollbackList.tsx`,
`RollbackResultView.tsx`; migration `20261204500000_quality_gate.sql`. Tests:
`quality-gate.test.ts`, `quality-rollback.test.ts`, `auto-decide.test.ts`,
`auto-decide-worker.test.ts`, CLI `agent-identity.test.ts`, console
`FixQualityPanel.test.tsx`, `MergeQueuePanel.test.tsx`.

## Context

On 2026-12-03 the owner's local workers ran lanes on cheaper models
(`composer-2.5`, `cursor-grok-4.6-xhigh`) to spend a usage pool before it
reset. About 80 fix PRs came from those lanes in one day, across six apps.
The owner then asked:

> mushi console should be able to detect and review such bad implementations
> and allow rollback or deployment decision robustly and flexibly … i think
> some of the designs looks weird.

What Mushi could and could not do that day:

- **Attribution was missing.** `fix_attempts.llm_model` was NULL for every
  local-worker fix. The model had to be rebuilt by hand from `work_claims`,
  the lane's audit log and the worker's config backups. Lanes change model,
  so "the lane's model now" is the wrong answer.
- **The AI review judges code, not design.** Opus' verdict (ADR 0030) is good
  at "does this fix the report"; it does not see that a card got a hex colour
  or that a screen scored lower.
- **"Decide for me" queued on the review's "merge" alone,** so a cheap
  model's screen change could ship with nobody looking.
- **Rollback existed only after a regression signal** (ADR 0035), never on a
  person's request, and not for a whole release.

Current practice (research, 2026-12-04): visual review tools (Chromatic,
Percy, Playwright snapshots) block a PR on a screen diff and treat a missing
baseline as "not checked", never as a pass; progressive delivery tools (Argo
Rollouts analysis, Flagger, LaunchDarkly guarded releases) hold or roll back
on a metric drop and keep the human decision for anything uncertain; hosting
platforms make "roll back" a redeploy of the previous build (Vercel instant
rollback) while the code is reverted separately; agent platforms mark agent
commits with trailers and keep the model in run metadata. Design-system lint
(no raw hex, tokens only, focus styles kept) is the cheap, deterministic part
of a design review.

## Decision

1. **Every fix names its agent and model.** A work claim stores the model and
   coding agent its lane ran *at claim time* (`work_claims.model`, `.agent`);
   the fix it produces copies the model into `fix_attempts.llm_model` (only
   where empty). Local-worker commits carry `Mushi-Model: <model>` beside
   `Mushi-Lane`, and the PR line says `model <id>`. The console shows "Made
   by Cursor · composer-2.5 · lane solo-boss" on every fix. Old fixes are not
   backfilled by a migration (production data); the gate backfills a fix's
   model when it evaluates it.

2. **A quality verdict per PR head: ship, hold or needs you.** Four checks,
   each pass / fail / needs a person / not checked / not needed:
   - *Model policy*: a screen or copy change (components, styles, locale and
     copy files; never tests) from a model the app does not trust for screens
     needs a person. Default trusted list: `claude-opus-*`, `claude-fable-*`,
     `grok-4.7-*`, `gpt-6*`; a vendor prefix (`cursor-`) is ignored when
     matching. An unknown model is not trusted.
   - *Design rules* on the added lines of screen files: hex colours and
     one-off colour classes outside token files, a removed focus outline
     without a focus-visible style, a removed screen-reader name, and the
     app's own banned words are failures; inline colours, `!important` and
     z-index ≥ 1000 are listed to look at.
   - *Screens*: for paths with a scorecard run on the PR's commit or branch,
     the 0–10 score against the latest earlier score; a drop of the app's
     limit (default 1 point) or more fails.
   - *First-time user test*: a fresh-eyes run on the change that stalled
     fails.
   - *Risk by path* (every change, screen or not): high = the database
     (migrations, SQL), CI, dependency manifests and lockfiles, instructions
     for coding agents (`CLAUDE.md`, `AGENTS.md`, `.cursor/`, `.claude/`),
     sign-in / permissions / payments (whole path words, so "lesson" is not
     "sso"), and deploy or app configuration. High needs a person whichever
     model wrote it. Low = copy, styles, docs, tests; medium = other code.
   - *Title*: a PR title that says nothing ("fix: fix the reported bug";
     fewer than two words that are not filler, after the conventional prefix,
     a `(MUSHI-…)` tag and a cut "…") fails. An unread title is not checked.
   - *AI review*: the latest finished review of this head can only add a
     stop: hold fails, fix-first needs a person, merge lifts nothing.
   - *The model's record*: over 30 days, the fixes the gate checked for a
     model on this app, how many it held, and how many were reverted or
     caught regressing. Two reverts, or three holds-or-reverts making up 30%
     or more of its fixes, take its trust away: every change it makes needs a
     person until old fixes leave the window. A record never grants trust to
     a model off the list. Before 2026-12-04 no fix named its model, so every
     record starts empty.

   Any failure → **hold**; else any "needs a person" → **needs you**; else
   **ship**. The strictest check wins, and nothing can turn a hold or a
   person into a ship. Missing evidence is "not checked" and is listed with
   every verdict, so a ship never hides a gap; a screen change with neither a
   screen score nor a user test is **needs you**, not a ship. An incomplete
   file list counts as a high-risk screen change.

   **Modes**, per app: `block` (default), `warn` (the verdict is stored and
   shown but stops nothing), `off` (everything ships; the checks are still
   shown). The research recommends starting a new gate in warn; Mushi starts
   in block because the gate is what lets "Decide for me" run again after
   the 2026-12-04 cheap-model day. Every mode change needs a reason and is
   audited (`quality.mode_changed`: who, from, to, why).

3. **The gate sits on every merge of an agent's PR.** Where Mushi merges on
   its own, the head is evaluated first and the verdict stored: "Decide for
   me" (ADR 0055) queues only a ship or a head a person approved (a held PR
   is neither queued nor closed, one `Held by the quality gate` event per
   head); a verified merge (ADR 0035) is skipped with the gate's reason; the
   merge queue checks the head before it merges, and a release train checks
   each member when it picks it, so a PR queued before the gate existed is
   checked too. The shared merge gate (`gated-merge.ts`, ADR 0030/0088) then
   reads the stored verdict (`quality-gate-read.ts`; the evaluation code
   stays out of the api functions, which sit at the upload limit): a service
   merge needs a ship or a person's approval of that head, and no verdict
   means not checked, so not merged. A person (the console, or an API key
   whose request waits for a person's approval, ADR 0088) is the "you" a
   needs-you verdict waits for, and with no stored verdict their merge is
   their own review; a stored hold still needs an owner or admin's override
   with a reason, as for the AI review.

4. **One-click rollback, with a result screen.**
   - *Revert this fix* (any member, merged fixes): the same revert PR the
     regression path opens, recorded as a `fix_regressions` row with signal
     `person_asked`; refused when a later commit touched the same files;
     asking twice returns the open revert. A fix folded into a batch reverts
     only its own files, to before that batch, and says so.
   - *Roll back this release* (owners and admins, merged trains): one revert
     PR of the release merge, and — only when the app set a deploy workflow
     (`project_settings.rollback_workflow`, a `workflow_dispatch` workflow) —
     a run of it on `mushi/rollback-<sha>` at the commit before the release.
     Without a workflow the step is listed as skipped, with how to set one.
   - Both answer with every step (done / failed / skipped, with the link it
     made and why it failed). Mushi never merges a revert on its own.
   - A new GitHub job scope `release_rollback` (contents + pull requests
     write; Actions write optional) keeps the token to the one repo.

5. **A rollback freezes the repo.** The `release_rollbacks` row of a rolled
   back release is a freeze while `lifted_at` is empty: no release train
   opens and no agent's fix merges on that repo (service merges refuse;
   a console owner or admin can override one merge with a reason). It lifts
   itself when the revert PR merges, or an owner or admin lifts it with a
   reason (`release.freeze_lifted`). The console shows it as "Frozen" with
   "Lift". Without it, the next train re-ships the change just rolled back.

6. **Per-app policy in the console**, next to "Decide for me": the mode
   (Block / Warn / Off, with a reason), models trusted for screens, the
   score drop that holds, whether a screen change needs a score, the deploy
   workflow, open freezes, and each model's record. Owners and admins change
   it; it is audited. With "Decide for me" off the panel says "Paused".

## Consequences

- A cheap model can keep fixing ordinary logic and tests on its own; its
  screen and copy changes wait for a person unless the app trusts it, and
  any model's database, CI, dependency, sign-in or payment change waits for
  a person. Dependency security bumps now need one click (Approve this
  commit) instead of merging on their own. A top model's screen change
  still holds when it breaks a design rule or a score.
- "Decide for me" queues a little later: the first tick that would queue a
  PR evaluates it (one more GitHub read per PR, cached 30 minutes per head).
- Screen scores and user tests are only as good as the runs that exist. Most
  fixes today have none, so most screen changes are "needs you" until Screens
  or a user test runs on their branch. Apps that want a score specifically
  turn on "A screen change needs a screen score".
- The design rules are a floor, not a design review. They catch the
  mechanical failures cheaply; the console still shows the PR for a person.
- The release redeploy depends on the app's own workflow accepting a branch
  ref. Mushi does not deploy anything itself.
- Follow-up, not built here: watch each train after deploy (error rate, key
  metrics) and propose the rollback on a drop; today a person presses it.
- Rejected: a second LLM "design judge" on every PR (cost, and a model's
  taste is exactly what the owner did not trust); blocking cheap models
  outright (they are fine for non-screen work); backfilling every old fix's
  model in the migration (production data; done per fix by the gate).

## Amendment 2026-12-05: who reverts and rolls back, and only once

- "Revert this fix" is for an owner or admin, with a reason (3 to 300
  characters, kept in the audit log), like "Roll back this release".
- A fix that shipped inside a batch is reverted by restoring its files to
  before the batch, so any other fix of the batch that changed one of those
  files is undone with it. Before writing anything the revert lists those
  fixes and the shared files, and goes on only when the person sends back
  exactly that list (`alsoUndo`). When no other fix shares a file, the
  revert undoes only this fix and runs at once. Reverting only this fix's
  own lines of a shared file is not built: the console points to GitHub.
- "Roll back this release" names the merge commit the person confirmed
  (`mergeSha`); a release whose merge commit changed is refused. The route
  claims the release first (`release_rollbacks` row in state `running`,
  unique per release while it stands, migration
  `20261205900000_release_rollback_once.sql`), so a second request returns
  the first rollback and never starts the deploy workflow twice. A failed
  or lifted rollback does not count.
- Revert, roll back, lift a freeze, approve a held commit and change the
  policy write their audit row first: no row, no change (ADR 0090).

## Amended 2026-12-17: risk is read from the bug too, not only the file names

A fix to a yearly tax limit in `reminder.service.ts` read as ordinary code, and a
fix to who may read whose jobs was rated low by its AI review. `changeRisk` now
reads three things, and any one makes a fix high risk: the paths (tax, payroll,
refunds, tenancy and roles added), the changed lines, and what the bug's report
and diagnosis say (`_shared/risk-words.ts`). Every gate that asks for a person
uses this one rule, and the stored AI review risk can only be raised by it. A
report that cannot be read counts as high.

Measured on 492 pull requests of ten apps (21 days to 2026-12-17): 43 more read
as high risk, 31 of them in the one app that does tax, none in five apps. All 43
came from the report's words; the changed lines added none beyond that, and stay
as a net for a report that says little. Single words such as "account" or "role"
are left out on purpose: ordinary reports use them.

Also from 2026-12-17 (owner's audit, WD-2): a diff that adds a way out of the app is high risk
whatever its paths say. That means a new outside address (one the file did not already name), a
script, frame or embed tag, a socket or event stream, a Content-Security-Policy source, or a module
from a URL or package registry. Docs, data files, comments, tests and fixtures, local and sample hosts
don't count. Over 208 recent pull requests that were not already high risk it flagged one: a tooling
script that opens a socket. Scripts run in CI too, so it stays flagged.
