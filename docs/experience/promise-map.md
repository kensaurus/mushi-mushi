<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Promise map

Each promise from [README.md](README.md), traced down to something that can fail a build or move
a number. `pnpm check:promise-map` (`scripts/check-promise-map.mjs`) reads this file: every
promise needs a Rule, a Check and a Metric line, every `path` in backticks must exist, and every
ADR named must exist. Gaps are named so they stay visible until closed.

Format per promise: **Rule** (enforced in code), **Check** (a test, guard or review that catches a
break), **Metric** (a number to watch), **Enforced by** (ADRs and files), **Gaps**.

Each metric is a nested bullet under **Metric** that says "Computed:" and where (a file, a view,
function or table a migration creates, or a route), or says "not computed yet" in words; the check
fails a metric that does neither, or names a place that does not exist. Whether a computed metric
produced a value in the last 7 days cannot be checked in CI, which has no database: the route
`GET /v1/admin/projects/:id/promise-health` is that check, and the Judge page shows its answer
under "Promise health" (`apps/admin/src/components/judge/PromiseHealthSection.tsx`).

Numbers counted from reports count **Your users** by default: reports whose stored `reporter_kind` is `end_user` (Home's switch, `apps/admin/src/lib/experienceView.ts`). **Everyone** is one click away. An audience with no reports reads Not measured, never 0% (review r7 S2, lead, on the owner's delegation).

Every metric also says whose rows it counts (Your users or Everyone, whatever the switch shows), how many it rests on, and when it was worked out: when the page asked, or for the grader's and the nightly numbers when that job last ran. A job's number last worked out more than half its window ago is stale and reads Needs you; a metric that is not checked always says why (review 2026-12-14 M1, M2, M5).

## N1 Intent first

- **Rule:** Stage 1 extracts the person's action, expectation and what actually happened before any diagnosis (`packages/server/supabase/functions/fast-filter/index.ts`); stage 2 states the intent behind a breakdown (`packages/server/supabase/functions/_shared/classify-stage2-schema.ts`).
- **Check:** The stage 2 golden set (ADR 0089) includes intent and breakdown expectations; a report page leads with what the person tried to do.
- **Metric:** each number, and where it is computed:
  - Share of the last 7 days' reports with an intent (stage 1's action and expectation; bar 80%). Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Journey completion where measured. Not computed yet.
- **Enforced by:** ADR 0069, ADR 0075, ADR 0089.
- **Gaps:** Intent was not stored before EBT v1; the widget did not ask "what happened?" until this release.

## N2 Keep the time span

- **Rule:** Rage and dead clicks become Signals, never silent (`packages/web/src/proactive-triggers.ts`, `packages/server/supabase/functions/_shared/report-signal.ts`); motion stays on transform and opacity (`scripts/check-motion-properties.mjs`).
- **Check:** Signals map to `ack` and `wait` at intake; slow interaction (INP) signals arrive from Sentry.
- **Metric:** each number, and where it is computed:
  - Rage clicks per 1,000 sessions. Computed: `packages/server/supabase/functions/_shared/promise-health.ts` from `table \`end_user_sessions\`` (`rage_clicks`, counted by the web SDK, `packages/web/src/rage-count.ts`), over the last 7 days' human sessions whose SDK counted them. No bar yet; the row shows how many sessions it rests on. React Native sessions are not counted.
  - Page load (LCP), layout shift (CLS) and slowest answer to a tap (INP), 75th percentile, over the last 7 days' human sessions whose SDK measured them. Computed: `packages/server/supabase/functions/_shared/promise-health.ts` from `table \`end_user_sessions\`` (`lcp_ms`, `cls`, `inp_ms`, sent by the web SDK, `packages/web/src/capture/performance.ts`). These are N2's own numbers. No bar yet; the tooltip names the Web Vitals "good" line.
  - Page load and layout shift, 75th percentile, over the last 7 days' reports that carried them. Labelled "reporters only": they describe people already in trouble. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Slowest response to a tap (INP) p95, over the reports in the last 7 days that carried one; no bar, since it samples moments someone reported, not every visit. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Lost-input reports (`con`), out of the reports diagnosed in the last 7 days. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
- **Enforced by:** ADR 0075, ADR 0076.
- **Gaps:** No rule yet that every submit control shows a pending state; reports alone under-count time breakdowns, so Signals are the main source.

## N3 Tools disappear; useful seams show; breakage hands control back

- **Rule:** Every page carries its posture (state and next step) (`apps/admin/src/components/PagePosture.tsx`, `packages/eslint-plugin-mushi-mushi/src/rules/no-missing-page-posture.ts`); a status page never hosts a setup form (`scripts/check-status-forms.mjs`); disclosures start closed (`scripts/check-disclosure-defaults.mjs`); buttons show what kind of action they are (`scripts/check-button-kinds.mjs`); no button does nothing (`scripts/check-dead-buttons.mjs`); errors become plain next steps (`packages/server/supabase/functions/_shared/humanize-error.ts`).
- **Check:** `pnpm check:design`; the one-job-per-view doctrine (`docs/design/one-job-per-view.md`); the fix review flags a change that hides a seam people use.
- **Metric:** each number, and where it is computed:
  - Each report's repair (who noticed, path, who fixed it, when, whether the reporter was told), derived by the view `report_repair` (`packages/server/supabase/migrations/20261215100000_report_repair_view.sql`), with the same rules in `packages/server/supabase/functions/_shared/report-repair.ts` and shown on the bug page (`apps/admin/src/components/report-detail/RepairTrail.tsx`); repairs by path over 30 days. Computed: view `report_repair`, counted by `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - "Reporter told": the share of an end user's `agent_fix` and `owner_fix` repairs whose visibility is not `silent`. Computed: view `report_repair`, counted by `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - `dead` count, out of the reports diagnosed in the last 7 days. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - An end user's report closed without a fix (`dismissed`, spam and sample data aside) with no sent close message to the reporter (`dismissed` or `closed`, or `duplicate_linked` for a duplicate), 30 days, bar 0 (review r2 P1-E). Computed: `packages/server/supabase/functions/_shared/promise-health-db.ts` and `promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Recovery rate after an error. Not computed yet.
  - Self-repair rate ([repair.md](repair.md), paths 2 to 3). Not computed yet: a report never shows those paths (see Gaps).
- **Enforced by:** ADR 0069, ADR 0099, ADR 0107, ADR 0118, ADR 0130, ADR 0131, ADR 0136 (Security › Encryption: each layer says what it is and what to do, with a fix prompt and the steps to check it yourself; `apps/admin/src/components/security/EncryptionSection.tsx`).
- **Gaps:** `no-missing-page-posture` checks that the component is present, not that it names a next step. A report proves only the code repairs (an AI fix, a fix by the team, a close), so the self-repair rate (paths 2 to 3) needs Signals and journey data; `report_repair` never emits those paths. `fix_decisions` is service-role only (ADR 0124), so the view is read through the API, not by a signed-in user directly.

## N4 Displays agree with each other and with reality

- **Rule:** One status per bug, computed once on the server (`packages/server/supabase/functions/_shared/bug-state.ts`); four status words only (`apps/admin/src/lib/statusWords.ts`); "shipped" means it reached the default branch, "live" means a production deploy contains it (`packages/server/supabase/functions/_shared/fix-live.ts`); a reporter hears "fixed" only once it is live (`packages/server/supabase/functions/_shared/notifications.ts`); a model's own confidence is never shown as a number and every judgement carries its evidence level (`packages/server/supabase/functions/_shared/assessment.ts`, `apps/admin/src/lib/assessment.ts`); a bug reads Confirmed only at E4 (a person, a re-check, an acceptance check after the fix went live, or a stopped signal) and Live below it, never "Fixed" (`apps/admin/src/lib/doneWords.ts`, `liveConfirmation` in `packages/server/supabase/functions/_shared/assessment.ts`); Fix first ranks `mis` and money or data breakdowns before people reached and severity (`apps/admin/src/lib/fixFirst.ts`); the Fix offer follows how often fixes for the report's kind shipped and says why in words, never the model's number (`packages/server/supabase/functions/_shared/fix-outcome-strata.ts`, `packages/server/supabase/functions/_shared/bug-state.ts`).
- **Check:** The comprehension guard reads rendered pages for repeats, raw ids and off-vocabulary status words (`apps/admin/src/lib/comprehension.ts`, `apps/admin/src/design-system/comprehension.test.tsx`); a source scan fails on any console string that says Fixed / 修正済み / 直りました about a report (`apps/admin/src/lib/doneWords.test.ts`); operator pages (Home, Judge, Promise health, Supervision, Shipped past a hold) render with every unread value null and must say Not measured or Not checked, never 0 (`apps/admin/src/design-system/operatorDisplays.test.tsx`); server text operator pages show never says Fixed, and only `isFixUndone` decides a fix was undone (`scripts/check-operator-displays.mjs`); console voice (`scripts/check-console-voice.mjs`).
- **Metric:** each number, and where it is computed:
  - Reporters told "fixed" before the fix was live: an AI fix of an end user's report, told before `live_at` and before the 7-day fallback for an app with no deploy signal (bar 0, 30 days). Computed: view `report_repair` (`told_fixed_at`), counted by `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - `mis` count, out of the reports diagnosed in the last 7 days. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`. By area: Home's grid, route `GET /v1/admin/projects/:id/experience/heat`.
  - Mushi Mushi's own displays: open `mis` reports among the findings of the newest signed-in Screens check of the Mushi Mushi app (14 days, causes grouped), checked breakdowns only; only on the Mushi Mushi app; Not measured until such a check exists (review r7 S1). Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, `packages/server/supabase/functions/_shared/promise-health-db.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Pages covered by the comprehension guard. Not computed yet as a number: `apps/admin/src/design-system/comprehension.test.tsx` lists the pages, and the list only grows.
  - Reporter "not fixed" replies after a "fixed" notice. Not computed yet.
- **Enforced by:** ADR 0075, ADR 0082, ADR 0084, ADR 0118, ADR 0119, ADR 0133 (no unscored number on screen; Mushi's own confidence is a display too), ADR 0134 (the Fix offer reads what shipped), ADR 0139 (Confirmed only at E4, Live below; Fix first follows the breakdown), ADR 0138 (one System One threshold in code and docs, and Jev shown, never acted on, until it beats stage 2 against people; `packages/server/supabase/functions/_shared/system-one.ts`, `packages/server/src/__tests__/system-one.test.ts`), ADR 0136 (a post-quantum layer that could not look says Not checked, never OK, and Supabase's chain is never shown as yours to fix; `packages/server/supabase/functions/_shared/pq-check/rules.ts`), ADR 0137 (Screens says which of the app's routes an explore run reached and why the others were not, never calls public pages "your app", and reads Not checked when only the budget left routes; `packages/server/supabase/functions/_shared/screen-coverage.ts`, `apps/admin/src/components/screens/ScreensCoverage.tsx`).
- **Gaps:** Counts shown on several pages need one selector each; this release folds CI-failing into one. A report confirmed by an acceptance check or a stopped signal moves to `verified` on fix-verifier's next tick (`sweepLiveConfirmations`, `packages/server/supabase/functions/_shared/live-proof.ts`), but only for fixes that went live in the last 30 days: older `fixed` rows wait for a one-off backfill.

## N5 Respect body and habit

- **Rule:** No 3xs text on interactive elements (`packages/eslint-plugin-mushi-mushi/src/rules/no-text-3xs-on-interactive.ts`); one page width and grid (ADR 0125); the console reads at 14 px (ADR 0078).
- **Check:** Screens captures at phone and desktop width; accessibility findings come in as `body`.
- **Metric:** each number, and where it is computed:
  - `body` and `hab` counts, out of the reports diagnosed in the last 7 days. Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Task time before and after a release. Not computed yet.
- **Enforced by:** ADR 0078, ADR 0099, ADR 0125.
- **Gaps:** Nothing yet flags a moved primary control (`hab`) at review time.

## N6 Others stay visible, undoable, and people keep their judgement

- **Rule:** Every merge path passes the same gates and a person approves agent merges (`packages/server/supabase/functions/_shared/gated-merge.ts`); automatic safety stops (`packages/server/supabase/functions/_shared/safety-stops.ts`); a quality gate and rollback for AI fixes (`packages/server/supabase/functions/_shared/quality-gate.ts`); every fix decision records who decided (`packages/server/supabase/functions/_shared/fix-decisions.ts`); each fix shows what it asks of its reviewer (`packages/server/supabase/functions/_shared/expectation-contract.ts`); a high-risk fix needs a person to read the diff (ADR 0132); a fix starts with no person only for a kind of report whose fixes provably ship more often than not, and fails closed (`packages/server/supabase/functions/_shared/autofix-brakes.ts`, `packages/server/supabase/functions/_shared/fix-outcome-strata-db.ts`, ADR 0134).
- **Check:** An independent review of every agent PR (`packages/server/supabase/functions/_shared/fix-review.ts`); a revert needs proof (ADR 0117).
- **Metric:** each number, and where it is computed:
  - High-risk fixes merged with no person reading the diff first (ADR 0132; bar 0; 30 days). Computed: `packages/server/supabase/functions/_shared/promise-health-db.ts`, by the read rule of `packages/server/supabase/functions/_shared/fix-supervision.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Held fixes shipped without a person: a fix the AI review held (hold or "fix first") that shipped inside a batch PR with no person's hold decision from a console session on that head before it shipped (D22; bar 0; 30 days, out of every fix shipped). Computed: `packages/server/supabase/functions/_shared/promise-health-db.ts`, by the rule of `packages/server/supabase/functions/_shared/fold-holds.ts` (heldShipsWithoutPerson, table `fix_hold_decisions`), route `GET /v1/admin/projects/:id/promise-health`.
  - Decisions by person, fold agent and policy (30 days). Bar: the owner's own target, set on Promises (review r4 P1-6; until it is set the number reads Needs you). Computed: `packages/server/supabase/functions/_shared/fix-supervision.ts`, route `GET /v1/admin/fixes/queue` (the Fixes strip) and route `GET /v1/admin/projects/:id/promise-health`; the target, route `PUT /v1/admin/projects/:id/promise-targets` (table `project_settings`).
  - High-risk "fine" decisions made after opening the diff: of the verified "fine" decisions on high-risk held fixes, those whose diff was open for a minute in the console or reviewed on GitHub on that head first (review r4 P0-1; read against acknowledged; 30 days). Bar: the owner's own target for high-risk fixes. Computed: `packages/server/supabase/functions/_shared/promise-health-db.ts` (table `fix_hold_decisions`, column `read_via`, written by route `POST /v1/admin/projects/:id/held-fixes/:attemptId/decide`), route `GET /v1/admin/projects/:id/promise-health`.
  - Regression rate of AI fixes against hand fixes, compared once each side has 10 fixes the regression watch followed. Computed: `packages/server/supabase/functions/_shared/fix-supervision.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Shipped-clean rate per kind of report, nightly. Computed: function `fix_outcome_strata_counts` into table `fix_outcome_strata` by `packages/server/supabase/functions/_shared/fix-outcome-strata-db.ts` (judge-batch).
  - Stage 2's ambiguous veto: how often fixes for unclear diagnoses shipped, against clear ones (ADR 0134). Computed: `packages/server/supabase/functions/_shared/fix-outcome-strata-db.ts` stores it nightly on its cron run; route `GET /v1/admin/projects/:id/promise-health` reads it.
- **Enforced by:** ADR 0030, ADR 0035, ADR 0088, ADR 0092, ADR 0102, ADR 0104, ADR 0117, ADR 0124, ADR 0132, ADR 0134.
- **Gaps:** An agent driving the owner's own browser reads as a person (ADR 0124 known gap).

## N7 Join what the user felt with what the system saw

- **Rule:** Evidence is graded by kinds of sign, words, pictures and traces, and "two kinds agree" needs two different kinds (`packages/server/supabase/functions/_shared/assessment.ts`); a System One model labels the breakdown in shadow mode beside stage 2 (`packages/server/supabase/functions/_shared/system-one.ts`). Every report records who wrote it, end user, operator, agent or machine (`packages/server/supabase/functions/_shared/reporter-kind.ts`), apart from where it came from (`packages/server/supabase/functions/_shared/report-source-kind.ts`); a fixed bug gets a proven test (ADR 0129); "already fixed" needs proof (ADR 0082).
- **Check:** Each layer-trace hypothesis says what it predicts and how to test it ([breakdowns.md](breakdowns.md#layer-trace)); the judge grades breakdown agreement over time.
- **Metric:** each number, and where it is computed:
  - Share of the last 7 days' reports with a breakdown (bar 80%, the owner's review P0-1). Computed: `packages/server/supabase/functions/_shared/promise-health.ts`, route `GET /v1/admin/projects/:id/promise-health`.
  - Diagnoses the grader agreed with: each report's latest grade in the last 14 days, a grade disagreeing only when `classification_agreed` is false; bar 80%, the Judge page's target (review r2 P0-B). Computed: `packages/server/supabase/functions/_shared/judge-agreement.ts`, read by route `GET /v1/admin/judge/stats`, route `GET /v1/admin/projects/:id/promise-health` and Home's Needs you.
  - EBT agreement rate: the grader's breakdown grades that agreed, last 7 days (method: [validation.md](validation.md)). Computed: `packages/server/supabase/functions/_shared/judge-breakdown.ts`, route `GET /v1/admin/judge/stats` and route `GET /v1/admin/projects/:id/promise-health`.
  - Share of diagnoses with evidence from both sides. Not computed yet: each report's evidence level is worked out (`packages/server/supabase/functions/_shared/assessment.ts`), but nothing counts them.
  - Layer-trace agreement with the reporter's own cause. Not computed yet.
- **Enforced by:** ADR 0076, ADR 0082, ADR 0129, ADR 0131, ADR 0133 (evidence ladder E0–E4: two kinds of sign for E2, "fixed" only at E4), ADR 0138 (Jev reads what stage 2 reads and is promoted per kind only on a finite-sample bound against people; `packages/server/supabase/functions/_shared/system-one.ts`; Stage 1's first read gives every report a provisional breakdown at most E1, `packages/server/supabase/functions/_shared/experience-writeback.ts`), ADR 0137 (the coverage map joins the routes real visitors opened with the routes the code defines and what the explorer reached as a persona; `packages/server/supabase/functions/_shared/screen-coverage.ts`, `packages/ux/src/explore-plan.ts`).
- **Gaps:** Rows stored before 2026-12-07 have no reporter kind until the backfill runs; readers fall back to the same rules. Not built yet (ADR 0133): accumulating weak Signals into a likely score over time, calibrated probabilities with conformal sets and proven auto-accept thresholds, retraining an open decision model on person corrections, mining unknown knowns (suppressed lints, skipped tests, stale known issues), and a map of where Mushi cannot see. ADR 0138's promotion needs a blind labelling queue (a person labels a sample without seeing either model's answer); review r2 P2-C adds it on the Judge page. Jev's shadow agreement (`sys1Agreement` in `system-one.ts`) has no console reader yet: it is read with SQL until two weeks of shadow answers exist, then shown on the Judge page beside the EBT agreement.
