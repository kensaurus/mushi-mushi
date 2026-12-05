# 0123. A fold keeps each fix as its own commit, at most 20 fixes per fold

Status: Accepted (2026-12-06). This records the owner's rule from the 2026-12-05 run ("folds
keep member commits under a merge commit, ≤ 20 fixes per fold") and how it applies to each
repository. The owner delegated design and approval to the lead and its agents.
Date: 2026-12-06

Related:
- ADR [0116](0116-mushi-check-on-every-pull-request.md) §6, folded fixes are watched per
  member;
- ADR [0117](0117-a-revert-needs-proof-the-fix-broke-ci-and-never-undoes-a-security-fix.md),
  reverts;
- ADR [0119](0119-shipped-is-what-the-customer-got-merged-is-the-attempts-own-pr.md),
  shipped vs merged.

## Context

A fold collects many Mushi fix PRs, and other fixes, into one PR per app. It keeps CI
minutes and deploys down: one push, one PR, one merge and one deploy (the owner's
batch-release rule). Two independent audits on 2026-12-05 found three problems:

- **Folds grew to 15–99 fixes.** glot #1569 changed 379 files. Nobody can review that well.
  DORA says regrouping small batches before they go downstream delays feedback, and that
  AI-written code costs more to review per line. Google limited how many AI-generated
  changes it sent per week, to protect reviewers.
- **Folds were squash-merged.** Squashing leaves one commit on the default branch. Reverting
  one bad fix meant reverting the whole batch, or a hand-made partial revert. A partial
  revert put "its own files back to before the batch" and could undo other members' changes
  to the same files (stage 7 finding 4).
- **The watch was blind to folds.** Before 0116/0119 only 28 of 288 shipped fixes were
  watched. A member whose fix broke something could not be named.

Merge settings measured on 2026-12-06 (`gh api repos/kensaurus/<repo>`):

| Repo | Merge commit | Squash | Rebase |
|---|---|---|---|
| glot.it, tsumagoi, lets-talk, help-her-take-photo, solo-boss-cloud-documentation, solo-boss-cloud_backend, the-wanting-mind, hear-hear, kensaur.us, mushi-mushi | allowed | allowed | allowed |
| yen-yen | **not allowed** | allowed | not allowed |

## Decision

1. **At most 20 fixes per fold, per app.** Split a larger queue into several folds, then
   release them together on one release branch as usual. The deploy is still batched; review
   is not.
2. **Each fix is its own commit in the fold.** Fold by cherry-picking or re-applying each
   fix as one commit:
   - its subject says what it fixes;
   - the body keeps the `Mushi report: <uuid>` line.
   Do not squash members together, and do not mix two fixes in one commit.
3. **Merge a fold with a merge commit** wherever the repository allows it. `git revert -m 1`
   then undoes the whole fold, and `git revert <member>` undoes one fix exactly. The fold
   PR's body lists the member commits with their report ids. A fold's members are named
   once per member in `fix_merge_gates`, as 0116 §6 says, so the watch can name one.
4. **yen-yen is squash-only, and stays that way.** The ruleset `main` belongs to the owner,
   and an agent does not change it. A yen-yen fold:
   - is squash-merged;
   - keeps its member commits reachable on the PR head (`refs/pull/<n>/head`, which GitHub
     keeps after the merge);
   - lists those commits in the squash body.
   A one-fix revert applies the reverse of that member commit's diff to `main`, never a
   revert of the whole squash. Changing yen-yen's merge settings is the owner's decision.
5. **Fold only what passed review.** Unchanged:
   - read each worker PR;
   - fold only correct, scoped fixes;
   - close each folded PR with "Folded into #<batch>".

## Rejected

- **One PR per fix.** It is the safest review unit. But it costs a full PR CI run and a
  deploy per fix, and the owner's batch rule exists because that cost was real (21,200
  minutes for one app in September).
- **Keeping squash and reverting by files.** That restores whole files to before the batch.
  It can undo other fixes in the same files.
- **Rebase merges.** They keep member commits, but rewrite their ids. The `Mushi report:`
  lines survive, but `fix_attempts.commit_sha` no longer matches. A merge commit keeps both.

## Consequences

- Fold PRs read as a list of small commits. A reviewer can step through them one at a time.
- Mushi's revert planner (`_shared/quality-rollback.ts`) can target one member of a fold.
  Teaching it to use the member commit instead of the batch is owed work and not
  done yet. Until then a person reverts a member with `git revert <sha>`.
- The cap of 20 is a ceiling, not a target. Fewer is better when the fixes touch the same
  files.
