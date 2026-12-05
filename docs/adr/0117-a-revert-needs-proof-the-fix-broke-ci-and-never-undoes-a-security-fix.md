# 0117. A revert needs proof the fix broke CI, and never undoes a security fix

Status: Accepted (2026-12-05). The lead of the 2026-12-05 run asked for it after closing an
automatic revert by hand; the owner delegated design and approval to the lead and its agents.
Date: 2026-12-05

Amends ADR [0035](0035-verified-fixes-merge-on-proof-not-on-a-verdict.md) (the regression
watch and its revert PRs).

## Context

ADR 0035 opens a revert PR when CI fails on the merge commit of a fix Mushi merged and no
later commit touched the fix's files. On 2026-12-05 that rule opened a revert of a fix that
raised a framework's security floor past a published advisory. Three checks had failed on
the merge commit: a dependency-alert check that had also failed on the commit before the
merge, a remote advisor scan that had failed two commits earlier, and a filesystem scan that
passed again on a later commit while the fix was still in. None was the fix's doing. Merging
the revert would have let the vulnerable versions back in.

Two things were missing: a check that the failure is the fix's, and a guard for fixes whose
removal re-opens a security hole.

## Decision

1. **Attribution before any revert.** For each check that failed on the merge commit, Mushi
   reads that check's result on up to 8 earlier commits (newest first) and on the later
   default-branch commits (oldest first; revert safety already guarantees they still hold
   the fix). It uses only check runs GitHub already has and re-runs nothing.
   - The check already failed on the last earlier commit that ran it: not the fix's.
   - It passed on a later commit: not the fix's (a flake, or fixed elsewhere).
   - It passed before and still fails later: the fix's. Only then does CI count as a
     regression, mark the fix regressed and allow a revert PR.
   - Otherwise (no later result yet, or the check never ran before): record nothing and look
     again on the next tick. After 24 hours without an answer, a person decides.
   - When the default branch's rules require checks, only those can blame the fix, as in the
     merge queue: a red check the repo does not require never causes a revert. With none
     required, the failures are compared with the base as the merge queue does (red there
     too, or did not run there, as an aggregator), and a check whose result depends on when
     it runs (an audit, an advisory or secret scan, Dependabot) goes to a person at once:
     an advisory published after the merge turns it red whatever merged.
2. **A security fix is never reverted on its own.** Before opening a revert, Mushi reads the
   report's source (a security advisory, the security check, a security or AI scan, the
   vulnerability watch: an RLS or grant fix carries no advisory text) and the fix's PR: a label containing "security", a GHSA or CVE id in its title, body or summary, a
   `>=` version floor raised in a dependency manifest, or the words "security fix/floor/
   patch/hole/advisory" or "vulnerability". Any one holds the revert.
3. **"Needs a person" is a revert state.** `fix_regressions.revert_state = 'needs_person'`
   (migration 20261205200000), with the reason in `detail` and the per-check evidence in
   `evidence.attribution` (or `evidence.revert`). The console shows it as **Check**, not
   **Broke**; a CI failure that is not the fix's does not set `regressed_at` and does not
   count against the app's stop-loss. A security fix whose CI really broke keeps
   `regressed_at`; only the revert waits.

## Consequences

- A merge whose checks were already red no longer produces a revert PR, so people stop
  closing Mushi reverts by hand and the stop-loss stops counting failures that were not the
  fix's.
- A real breakage of a check that was green before is still reverted, but only once a later
  commit confirms it, so a revert can open up to one CI cycle later than before.
- Detection of a security fix is by text, label and manifest shape; a security fix that says
  none of these can still be reverted, and a person still merges every revert.

Rejected: re-running the failed jobs on the merge commit (it spends the customer's CI
minutes, needs `actions: write`, and a re-run on an old commit can still differ from main);
skipping every scan-type check by name (names vary per repo, and a scan can legitimately
catch a fix).
