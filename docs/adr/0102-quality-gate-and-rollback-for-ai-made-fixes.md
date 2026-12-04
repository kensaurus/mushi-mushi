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
`_shared/quality-gate-db.ts` (gather, evaluate, store, approve),
`_shared/quality-rollback.ts` + `quality-rollback-github.ts` (revert a fix,
roll back a release), `_shared/auto-decide.ts` (`gateQueue`),
`merge-queue/auto-decide.ts` and `merge-queue/index.ts`,
`fix-verifier/index.ts` (`liveQualityGate`), `api/routes/quality-gate.ts`
(api-loop), `api/routes/work.ts` (claim model), CLI
`commands/agent-identity.ts` and `worker/daemon.ts` (`Mushi-Model`), console
`lib/qualityGate.ts`, `components/fixes/FixQualityPanel.tsx`,
`QualityGateSettings.tsx`, `ReleaseRollbackList.tsx`,
`RollbackResultView.tsx`; migration `20261204300000_quality_gate.sql`. Tests:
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

   Any failure → **hold**; else any "needs a person" → **needs you**; else
   **ship**. Missing evidence is "not checked" and is listed with every
   verdict, so a ship never hides a gap. An incomplete file list counts as a
   screen change. With the gate off for an app, everything ships and the
   checks are still shown.

3. **The gate sits on every automatic merge.** "Decide for me" (ADR 0055)
   queues an approved PR only when its head's verdict is ship, or a person
   approved that exact head; a head never checked waits. A held PR is
   neither queued nor closed (one `Held by the quality gate` event per head).
   A verified merge (ADR 0035) is skipped with the gate's reason. A person
   queuing a PR by hand is their decision and is not gated.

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

5. **Per-app policy in the console**, next to "Decide for me": gate on/off,
   models trusted for screens, the score drop that holds, whether a screen
   change needs a score, and the deploy workflow. Owners and admins change
   it; it is audited.

## Consequences

- A cheap model can keep fixing logic, dependencies and tests on its own; its
  screen and copy changes wait for a person unless the app trusts it. A top
  model's screen change still holds when it breaks a design rule or a score.
- "Decide for me" queues a little later: the first tick that would queue a
  PR evaluates it (one more GitHub read per PR, cached 30 minutes per head).
- Screen scores and user tests are only as good as the runs that exist. Most
  fixes today have none; the verdict says "not checked" for them rather than
  pretending. Apps that want proof turn on "A screen change needs a screen
  score".
- The design rules are a floor, not a design review. They catch the
  mechanical failures cheaply; the console still shows the PR for a person.
- The release redeploy depends on the app's own workflow accepting a branch
  ref. Mushi does not deploy anything itself.
- Follow-ups, not built here: a rollback should freeze the app's next train
  until the revert merges (Vercel's instant rollback freezes auto-assignment
  the same way); a model's hold and revert record should be able to demote it
  from the trusted list; a gate mode "warn" before "block" for new rules.
- Rejected: a second LLM "design judge" on every PR (cost, and a model's
  taste is exactly what the owner did not trust); blocking cheap models
  outright (they are fine for non-screen work); backfilling every old fix's
  model in the migration (production data; done per fix by the gate).
