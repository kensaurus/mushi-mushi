<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0134. Fix offers and automatic fixes follow what shipped, not what a model said

Status: Accepted (2026-12-08). The owner asked to "enhance the threshold based on research and
mathematical optimal model" and delegated the decision; the lead decided on that delegation.
Supersedes the 0.8 threshold in ADR [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md)
§5–§7 and the confidence half of ADR [0121](0121-every-path-that-starts-an-agent-asks-the-same-questions.md);
amends 0075 §6 (the one-try stop). Corrects the table in ADR
[0133](0133-every-judgement-shows-likelihood-evidence-and-action-apart.md).
Date: 2026-12-08
Serves promise: N4 (displays agree with reality) and N6 (people keep their judgement), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

Mushi Mushi offered Fix on a report nobody sent, and let fixes start with no person (automatic
fixes, a lane picking an open report, spend-down), when the report's confidence was 0.8 or more.
A read-only check on 2026-12-08 over 1,929 reports with a fix attempt (outcome: a fix merged or
shipped, and its signal did not come back):

- **The number is mostly not Stage 2's.** Of 2,698 reports with one, 1,882 carry Stage 1's
  number, 578 Stage 2's and 236 a check's own value; 1,758 of the 1,762 at 0.95 or more never ran
  Stage 2. The 124 reports at 0.40 are the fallback written when no model provider answers
  (`stage1-heuristic.ts`); none of their fixes shipped clean. ADR 0133's table is corrected by this.
- **It does not rank outcomes.** Within Stage 1, AUC 0.56 (0.50 once the one no-model batch is
  capped); within Stage 2, 0.60. Refitted weekly, as a nightly job would have been, every model,
  the raw number included, ranked at AUC 0.49 to 0.52. Recalibration (Platt, isotonic) lowered the
  Brier score from 0.436 to 0.263, but only by correcting the average, which drifted from 0.38 to
  0.60 shipped clean in November.
- **What does differ is the kind of report**, how it was diagnosed times where it came from. Over
  the last 60 days (exact bounds, Bonferroni over nine kinds): Stage 2 diagnoses of Mushi Mushi's
  own check findings shipped clean 73% of the time (n 73, four projects, lower bound 0.59); Sentry
  issues 18 to 23% (n 211, upper bounds 0.29 and 0.33); the rest 26 to 60%.
- **Costs.** Logged model spend is about $0.13 per fix-attempted report (the PR review); lane and
  Cursor runs are not in the ledger, and a person's review time is not recorded anywhere. The
  break-even ratios below are judgements, recorded here.

## Decision

1. **The model's own number gates nothing.** It stays stored (`reports.confidence`, `p_raw`) for
   calibration and monitoring. Two categorical vetoes remain: no model diagnosed the report
   (Stage 1's no-model fallback, or no diagnosis at all), or Stage 2 called it ambiguous (below 0.5,
   as its prompt defines).
2. **The kind of report decides.** Kind = how it was diagnosed (none, stage1, stage2, rule) ×
   where it came from (widget, api, sentry, alarm, check, other). Each night the existing
   judge-batch run counts each kind's last 60 days (`fix_outcome_strata_counts`) and writes one row
   per kind to `fix_outcome_strata` (`_shared/fix-outcome-strata.ts`, `-db.ts`).
3. **The Fix offer** (a person decides): a person's report leads with Fix; a signal and the
   labelled sample never do; any other report leads with Fix unless no model diagnosed it, Stage 2
   called it ambiguous, or its kind provably ships less than one time in three (exact upper bound
   below 1/3 at δ = 0.1, Bonferroni over kinds, n ≥ 30). One in three is the break-even when a
   wasted try costs a third of what a shipped fix saves (Elkan 2001, p* = C/V). Missing counts
   never hold a report back: a person decides.
4. **Anything with no person** runs only on a certified kind: its exact lower bound at δ = 0.1,
   Bonferroni over kinds, reaches τ = 0.5 for automatic fixes and lanes (an unrequested PR costs
   half of what a shipped fix saves) or τ = 1/3 for spend-down (prepaid credits); with n ≥ 30 and
   at least three projects, none over half. A kind keeps a certification until its bound falls
   below τ − 0.05. No model, ambiguous, or no counts means not certified (fail closed). This is
   Learn-Then-Test (Angelopoulos et al.): risk control as a multiple hypothesis test per kind.
5. **The one-try stop** (0075 §6) applies to uncertified kinds: after one failed automatic try,
   the bug waits for a person.
6. **What the console shows.** Evidence words and the action, never a number. The "look first"
   reason is one sentence from the server (`bug_state.fix_offer_reason`); the "Low confidence"
   chip becomes a "Check the evidence" chip driven by it. Settings lists, in words, the kinds
   "Draft fixes for confident diagnoses" fixes on its own. A likelihood word for a kind
   (`qualifierFor`) may appear only once the nightly row says `word_ready`: its rate held within
   0.05 over the last four weeks and beat the base rate's Brier score.

## Consequences

- On the last 60 days of reports nobody sent, the Fix offer leads on 1,078 reports instead of
  1,194, with 469 clean ships instead of 488 and 609 wasted tries instead of 706. The 335 that move
  to "look first" are the no-model fallback (0 clean ships) and Sentry issues (44 of 211). Net
  value is higher for any cost ratio from 0.25 to 0.5.
- Reports eligible for work with no person fall from 1,895 (41% shipped clean) to about 73 (73%).
  No project is on the "confident" dial today, so this bites on lane self-pick and spend-down.
  Fixes a person starts are unchanged. Until the first nightly fit, nothing starts on its own.
- A kind needs about 32 recent fixes at a 70% clean rate, or 127 at 60%, before anything starts
  on its own. New projects start with nothing automatic; outcomes accrue from fixes people start.
- Outcomes exist only for reports someone tried. Nightly re-certification on overlapping windows
  is outside Learn-Then-Test's one-shot guarantee; the 60-day window and the hysteresis limit the
  damage. The raw number's AUC per kind is stored nightly (`praw_auc`); if it ever ranks outcomes
  (lower bound above 0.6 at n ≥ 200), an amendment may add it back within a kind.
- What a failed fix means (Needs you, or Fix failed with Retry) reads only the person rule and the
  two vetoes, never the kind's counts, so every Needs you / Working / Done count needs no extra read
  (the MB-089 read budget). A failed fix on a kind that rarely ships therefore shows Retry, while the
  same bug before its first try leads with "look first"; the one-try stop still keeps it from
  retrying on its own.
- Five copies of 0.8 went (console fallback, bug state, autofix brakes, the list chip, the
  diagnosis graph), and fix-packet's 0.7. The console fallback gained the signal and sample checks
  the server already had, so a rage-tap guess cannot lead with Fix when `bug_state` is missing.

## Rejected

- **Recalibrating the number** (isotonic, Platt or Beta) and keeping a threshold on it. It improves
  the average and ranks nothing out of time; isotonic also overfits small sets (Niculescu-Mizil &
  Caruana 2005; Kull et al. 2017).
- **Per-project partial pooling.** It made the rolling Brier worse (0.305 against 0.265): project
  effects did not hold from month to month. Revisit when projects have a few hundred outcomes each.
- **Conformal risk control and a risk–coverage threshold.** Both need a score that ranks; this one
  does not.
- **Thompson sampling for the threshold.** It explores by deliberately starting uncertain fixes.
  Person-started fixes already supply outcomes for every kind. Revisit if automatic fixes become
  the main path.
- **Keeping 0.8 until more data.** The data is enough to show that the number decides nothing.

## Evidence for the ambiguous refusal (2026-12-09)

The owner's review asked why Decision 1 keeps Stage 2's "ambiguous" veto when Stage 2's number
ranks outcomes at AUC 0.60. A read-only check over the last 60 days, fixes tried on Stage 2
reports, split at 0.5:

| Stage 2 confidence | Fixes tried | Shipped | Rate | Exact 95% bound (two-sided) |
|---|---|---|---|---|
| 0.5 or more | 427 | 175 | 41.0% | lower ≈ 36% |
| below 0.5 | 25 | 3 | 12.0% | upper ≈ 31% |

The ambiguous side's upper bound (31.2%) is below the confident rate (41%), and below even its
lower bound, so the refusal stays for fixes that start with no person. A person can still start
one: Decision 3's Fix offer only leads with "look first".

Re-measure monthly from the nightly fit. Since this date `refreshFixOutcomeStrata`
(`_shared/fix-outcome-strata-db.ts`) stores the same split on its `cron_runs` row
(`metadata.ambiguousRefusal`, `ambiguousRefusalEvidence` in `_shared/fix-outcome-strata.ts`):
the counts and rates of both sides, the ambiguous side's exact two-sided 95% upper bound, and
`holds`. Drop the refusal, by amending this ADR, once the upper bound reaches the 0.5-or-more rate
(`holds` false). To compare like with like:

- "Shipped" in the stored numbers is `shipped_ok` from `fix_outcome_strata_counts`: merged or
  shipped and its signal did not come back. The 175 above may count shipped fixes that later
  regressed; the first stored row is the baseline for the monthly comparison.
- The bound here is two-sided 95% (2.5% in each tail), a different rule from the one-sided
  δ = 0.1 with Bonferroni that Decisions 3 and 4 use for kinds. It answers one question about one
  veto, so no correction over kinds applies.
- The split reads `p_raw`, the report's number rounded to two places, so a raw 0.495 counts as
  0.50 (confident). Stage 2 writes its own number to `reports.confidence`, so `p_raw` is Stage 2's
  on these rows.

## Amendment, 2026-12-15: a wider spend-down rule for a limited time (Proposed)

Status: Proposed. The owner approved widening spend-down on 2026-12-15 ("sure go ahead"), so the
prepaid Cursor credits are spent before they reset (kensaurus 12-19, Kenji 12-21). Every kind
certified at τ = 1/3 had run out of reports. This amendment records how the widening was done.
It changes nothing until the owner accepts it or lets it lapse.

- **Rule:** while the secret `MUSHI_SPEND_DOWN_WIDE_UNTIL` holds an ISO time that has not yet
  passed, spend-down on an app an operator owns (`isOperatorProject`) also takes a kind whose own
  rate `shipped_ok / n` reaches τ_spend = 1/3. Today a kind also needs its 90% lower bound to reach
  1/3. The kind still needs n ≥ minN (30) and at least minProjects (3) apps. A report no model
  read, or one Stage 2 called ambiguous, stays out.
- **Who checks it:** the spend-down worker (when picking) and fix-worker (the gate) both call
  `spendDownPurposeFor`. That function reads the app's owner and the time limit directly, never
  from the dispatch's metadata, so a tenant's app never gets the rule.
- **Time limit:** the rule ends on its own at that time. A time more than 14 days ahead, or one
  that cannot be read, holds nothing, so a forgotten value cannot widen it for good.
- **Kinds that cross the bar on the fit of 2026-12-15:**

  | Kind | Shipped | Fixes | Rate |
  |---|---|---|---|
  | rule check | 54 | 155 | 0.35 |
  | stage1 Sentry | 28 | 77 | 0.36 |
  | stage2 API | 23 | 47 | 0.49 |
  | stage2 widget | 65 | 176 | 0.37 |

  stage2 Sentry (0.28) stays out.
- **What gets through the later brakes:** the floor and cap of `ask_cap_and_source_floor` and
  `public_reports_wait` still apply. Both are at stage ring0, and every operator app is ring 0.
  (2026-12-24: both are on for every app.)
  - **Admitted:** security findings (`security_check`, `security_advisory`). They are exempt from
    the floor and the cap, so these are what this rule adds: 8 never tried and up to 10 retries on
    the operator's apps that day.
  - **Still held:** library-modernizer and Sentry by the source floor; API reports by the ask
    cap; widget reports until a person queues them.
- **Not in this amendment:** to spend more, the owner can decide the fixes that wait (the ask cap
  counts them) or lift the source floor. Both are owner calls.
- **Unchanged:** the ask cap, the per-report budget and the high-risk diff gate (ADR 0132) apply
  as before.

## Sources (read 2026-12-08)

- Elkan, "The Foundations of Cost-Sensitive Learning", IJCAI 2001, eq. 2. https://cseweb.ucsd.edu/~elkan/rescale.pdf
- Niculescu-Mizil & Caruana, "Predicting Good Probabilities With Supervised Learning", ICML 2005. https://www.cs.cornell.edu/~alexn/papers/calibration.icml05.crc.rev3.pdf
- Kull, Silva Filho & Flach, "Beta calibration", AISTATS 2017. https://proceedings.mlr.press/v54/kull17a.html
- Angelopoulos, Bates, Candès, Jordan & Lei, "Learn then Test". https://arxiv.org/abs/2110.01052
- Angelopoulos, Bates, Fisch, Lei & Schuster, "Conformal Risk Control". https://arxiv.org/abs/2208.02814
- Geifman & El-Yaniv, "Selective Classification for Deep Neural Networks", 2017. https://arxiv.org/abs/1705.08500
- Russo et al., "A Tutorial on Thompson Sampling", 2018. https://arxiv.org/abs/1707.02038
