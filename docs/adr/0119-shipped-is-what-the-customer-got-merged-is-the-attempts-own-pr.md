# 0119. Shipped is what the customer got; merged is the attempt's own PR

Status: Accepted (2026-12-05). The lead of the 2026-12-05 run decided it on the owner's
delegation, after a pipeline audit found closed fix PRs recorded as merged.
Date: 2026-12-05. Amended 2026-12-23 by ADR
[0151](0151-a-merge-closes-a-report-only-with-its-change-in-the-final-diff.md): the head commit alone no longer proves that a batch shipped a fix

Amends the F1 change of 2026-12-04, which marked a fix merged when its change shipped
inside another PR (`fix-release-ship.ts`).

## Context

When a person folds several fix PRs into one batch PR, Mushi records which batch shipped
each fix (`merged_via_pr_*`). Until now it also set the fix attempt's `merged_at` and
`pr_state = 'merged'`, although the attempt's own PR was closed. On 2026-12-05 that
covered 282 attempts in 8 apps. The bug pages were right ("shipped in PR #N"), but every
engineering record that reads `merged_at` counted merges that never happened: model
quality records and per-model trust, the quality gate's track record, agent behaviour,
and the per-attempt regression watch.

## Decision

Two facts, two fields on `fix_attempts`:

- `merged_at`: the attempt's own pull request merged. Nothing else sets it.
- `shipped_at`: the attempt's change reached the default branch, through its own merge
  (a trigger copies `merged_at`) or a batch PR (`merged_via_pr_*`). `shipped_as_is` is
  true when the batch carried the fix's head commit, so its diff landed unchanged.

Readers pick by what they mean:

- **What the customer got** reads `shipped_at`: the report's state, Live and the deploy
  chip, the fix pipeline trail, Home and console counts, the public scoreboard, the
  activation funnel, and the `fixes_succeeded` meter. Billing is unchanged for customers:
  a shipped report is a succeeded fix, metered once.
- **Engineering records** read the attempt's own merge, or `shipped_as_is`: agent
  behaviour per day (merges and regressions) and the per-model run outcomes.
- **The 72 h regression watch** follows what shipped: ADR 0116 gives a batch-shipped fix a
  `fix_merge_gates` row at the batch's merge commit, so safety stops see it. A regression
  it finds counts against the attempt's engineering record only for an own merge or an
  as-is ship.
- **PR actions** (follow-ups, CI repair, review, verify) keep reading the attempt's own PR
  state; a batch-shipped attempt's PR is closed, and a shipped fix gets no follow-up.

A one-off correction gives the attempts merged only through another PR (282 when first
counted, 285 on 2026-12-05 08:25Z, 29 of them as-is) `merged_at = null`, `pr_state =
'closed'`, keeps `shipped_at` and `merged_via_pr_*`, and marks those whose ship evidence
was their head commit as `shipped_as_is`. It is its own migration (20261205300200),
applied only after the release's edge deploy is verified: older code would promote the
corrected rows again. The schema (20261205300100) is applied right after the merge.

## Consequences

- Model and agent records stop counting batch merges as the agent's own; a fix shipped
  as-is still counts.
- Nothing a customer sees changes: reports, Live, counts and metering read "shipped".
- Every new reader of a fix's merge has to choose: `shipped_at` for what reached the app,
  `merged_at` for the attempt's own PR.
