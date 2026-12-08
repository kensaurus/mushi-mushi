<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Promise map

Each promise from [README.md](README.md), traced down to something that can fail a build or move
a number. `pnpm check:promise-map` (`scripts/check-promise-map.mjs`) reads this file: every
promise needs a Rule, a Check and a Metric line, every `path` in backticks must exist, and every
ADR named must exist. Gaps are named so they stay visible until closed.

Format per promise: **Rule** (enforced in code), **Check** (a test, guard or review that catches a
break), **Metric** (a number to watch), **Enforced by** (ADRs and files), **Gaps**.

## N1 Intent first

- **Rule:** Stage 1 extracts the person's action, expectation and what actually happened before any diagnosis (`packages/server/supabase/functions/fast-filter/index.ts`); stage 2 states the intent behind a breakdown (`packages/server/supabase/functions/_shared/classify-stage2-schema.ts`).
- **Check:** The stage 2 golden set (ADR 0089) includes intent and breakdown expectations; a report page leads with what the person tried to do.
- **Metric:** Share of classified reports with an intent; journey completion where measured.
- **Enforced by:** ADR 0069, ADR 0075, ADR 0089.
- **Gaps:** Intent was not stored before EBT v1; the widget did not ask "what happened?" until this release.

## N2 Keep the time span

- **Rule:** Rage and dead clicks become Signals, never silent (`packages/web/src/proactive-triggers.ts`, `packages/server/supabase/functions/_shared/report-signal.ts`); motion stays on transform and opacity (`scripts/check-motion-properties.mjs`).
- **Check:** Signals map to `ack` and `wait` at intake; slow interaction (INP) signals arrive from Sentry.
- **Metric:** Rage clicks per 1,000 sessions; interaction-to-next-paint p95; lost-input reports (`con`).
- **Enforced by:** ADR 0075, ADR 0076.
- **Gaps:** No rule yet that every submit control shows a pending state; reports alone under-count time breakdowns, so Signals are the main source.

## N3 Tools disappear; useful seams show; breakage hands control back

- **Rule:** Every page carries its posture (state and next step) (`apps/admin/src/components/PagePosture.tsx`, `packages/eslint-plugin-mushi-mushi/src/rules/no-missing-page-posture.ts`); a status page never hosts a setup form (`scripts/check-status-forms.mjs`); disclosures start closed (`scripts/check-disclosure-defaults.mjs`); buttons show what kind of action they are (`scripts/check-button-kinds.mjs`); no button does nothing (`scripts/check-dead-buttons.mjs`); errors become plain next steps (`packages/server/supabase/functions/_shared/humanize-error.ts`).
- **Check:** `pnpm check:design`; the one-job-per-view doctrine (`docs/design/one-job-per-view.md`); the fix review flags a change that hides a seam people use.
- **Metric:** Recovery rate after an error; `dead` count; self-repair rate ([repair.md](repair.md)).
- **Enforced by:** ADR 0069, ADR 0099, ADR 0107, ADR 0118, ADR 0130.
- **Gaps:** `no-missing-page-posture` checks that the component is present, not that it names a next step.

## N4 Displays agree with each other and with reality

- **Rule:** One status per bug, computed once on the server (`packages/server/supabase/functions/_shared/bug-state.ts`); four status words only (`apps/admin/src/lib/statusWords.ts`); "shipped" means it reached the default branch, "live" means a production deploy contains it (`packages/server/supabase/functions/_shared/fix-live.ts`); a reporter hears "fixed" only once it is live (`packages/server/supabase/functions/_shared/notifications.ts`); a model's own confidence is never shown as a number and every judgement carries its evidence level (`packages/server/supabase/functions/_shared/assessment.ts`, `apps/admin/src/lib/assessment.ts`); the Fix offer follows how often fixes for the report's kind shipped and says why in words, never the model's number (`packages/server/supabase/functions/_shared/fix-outcome-strata.ts`, `packages/server/supabase/functions/_shared/bug-state.ts`).
- **Check:** The comprehension guard reads rendered pages for repeats, raw ids and off-vocabulary status words (`apps/admin/src/lib/comprehension.ts`, `apps/admin/src/design-system/comprehension.test.tsx`); console voice (`scripts/check-console-voice.mjs`).
- **Metric:** `mis` count by app; pages covered by the comprehension guard; reporter "not fixed" replies after a "fixed" notice.
- **Enforced by:** ADR 0075, ADR 0082, ADR 0084, ADR 0118, ADR 0119, ADR 0133 (no unscored number on screen; Mushi's own confidence is a display too), ADR 0134 (the Fix offer reads what shipped).
- **Gaps:** Counts shown on several pages need one selector each; this release folds CI-failing into one.

## N5 Respect body and habit

- **Rule:** No 3xs text on interactive elements (`packages/eslint-plugin-mushi-mushi/src/rules/no-text-3xs-on-interactive.ts`); one page width and grid (ADR 0125); the console reads at 14 px (ADR 0078).
- **Check:** Screens captures at phone and desktop width; accessibility findings come in as `body`.
- **Metric:** `body` and `hab` counts; task time before and after a release.
- **Enforced by:** ADR 0078, ADR 0099, ADR 0125.
- **Gaps:** Nothing yet flags a moved primary control (`hab`) at review time.

## N6 Others stay visible, undoable, and people keep their judgement

- **Rule:** Every merge path passes the same gates and a person approves agent merges (`packages/server/supabase/functions/_shared/gated-merge.ts`); automatic safety stops (`packages/server/supabase/functions/_shared/safety-stops.ts`); a quality gate and rollback for AI fixes (`packages/server/supabase/functions/_shared/quality-gate.ts`); every fix decision records who decided (`packages/server/supabase/functions/_shared/fix-decisions.ts`); each fix shows what it asks of its reviewer (`packages/server/supabase/functions/_shared/expectation-contract.ts`); a high-risk fix needs a person to read the diff (ADR 0132); a fix starts with no person only for a kind of report whose fixes provably ship more often than not, and fails closed (`packages/server/supabase/functions/_shared/autofix-brakes.ts`, `packages/server/supabase/functions/_shared/fix-outcome-strata-db.ts`, ADR 0134).
- **Check:** An independent review of every agent PR (`packages/server/supabase/functions/_shared/fix-review.ts`); a revert needs proof (ADR 0117).
- **Metric:** Fixes merged without the diff opened; decisions by person, fold agent and policy; regression rate of AI fixes against hand fixes; shipped-clean rate per kind of report, nightly (`fix_outcome_strata`).
- **Enforced by:** ADR 0030, ADR 0035, ADR 0088, ADR 0092, ADR 0102, ADR 0104, ADR 0117, ADR 0124, ADR 0132, ADR 0134.
- **Gaps:** An agent driving the owner's own browser reads as a person (ADR 0124 known gap).

## N7 Join what the user felt with what the system saw

- **Rule:** Evidence is graded by kinds of sign, words, pictures and traces, and "two kinds agree" needs two different kinds (`packages/server/supabase/functions/_shared/assessment.ts`); a System One model labels the breakdown in shadow mode beside stage 2 (`packages/server/supabase/functions/_shared/system-one.ts`). Every report records who wrote it, end user, operator, agent or machine (`packages/server/supabase/functions/_shared/reporter-kind.ts`), apart from where it came from (`packages/server/supabase/functions/_shared/report-source-kind.ts`); a fixed bug gets a proven test (ADR 0129); "already fixed" needs proof (ADR 0082).
- **Check:** Each layer-trace hypothesis says what it predicts and how to test it ([breakdowns.md](breakdowns.md#layer-trace)); the judge grades breakdown agreement over time.
- **Metric:** Share of diagnoses with evidence from both sides; layer-trace agreement with the reporter's own cause; EBT agreement rate ([validation.md](validation.md)).
- **Enforced by:** ADR 0076, ADR 0082, ADR 0129, ADR 0131, ADR 0133 (evidence ladder E0–E4: two kinds of sign for E2, "fixed" only at E4).
- **Gaps:** Rows stored before 2026-12-07 have no reporter kind until the backfill runs; readers fall back to the same rules. Not built yet (ADR 0133): accumulating weak Signals into a likely score over time, calibrated probabilities with conformal sets and proven auto-accept thresholds, retraining an open decision model on person corrections, mining unknown knowns (suppressed lints, skipped tests, stale known issues), and a map of where Mushi cannot see. Jev's shadow agreement (`sys1Agreement` in `system-one.ts`) has no console reader yet: it is read with SQL until two weeks of shadow answers exist, then shown on the Judge page beside the EBT agreement.
