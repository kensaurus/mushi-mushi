<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Decisions taken on the owner's delegation

The owner asked the lead to build the experience framework "thoroughly" and to decide the open
points ("ADR is just a guideline: overturn it if it doesn't fit the overall picture";
[ADR 0131](../adr/0131-the-experience-promise-and-seven-promises.md)). These are the calls the lead
made without asking, gathered for the owner's review (north-star review 2026-12-09, P2-16). Each
says what was decided, why, the evidence, and where it is written. Plan section numbers refer to
the Experience Breakdown Framework plan (v1.1, 2026-12-07), which stays with the owner.

To answer, mark each entry **confirm** or **change** (with what to change). A change becomes a new
or amended ADR.

Every decision still *proposed* is counted on the Mushi Mushi app's Home, in Needs you, for the
platform operator only: one row with how many wait, how many are over 14 days, and a link to the
oldest entry (D30, amended 2026-12-11). Nothing is reverted. The console reads a copy of this file;
after editing it, run `pnpm gen:delegated-decisions`.

What the owner said in chat is recorded here by the lead. It reads "recorded by the lead, not
verified" in the console until the owner confirms the entry there with their authenticator (ADR
[0144](../adr/0144-letting-agents-do-more-needs-a-persons-check.md)).

Each entry records who decided it, after MADR 4.0 (`status`, `decision-makers`, `consulted`;
https://adr.github.io/madr/): **Status** is *proposed* until the owner accepts it; **Decision-makers**
says who actually decided (the owner, or the lead acting on the owner's delegation); **Consulted**
names a reviewer whose recommendation was followed. A reviewer's recommendation is advice, never
the owner's decision (review r3 P0-3, 2026-12-10). No entry has been accepted by the owner personally; on 2026-12-11 the owner delegated acceptance to the lead (below).

On 2026-12-11 the owner asked the lead to answer D1–D30 from research. Each entry's **Lead's
answer** line holds that answer and its evidence (code at master, production queries, outside
sources, read 2026-12-11). It is the lead's answer, not the owner's acceptance: The owner then delegated the acceptance too ("do it for me", 2026-12-11):
every entry is *accepted* by the lead on that delegation, with D20 tightened, D21 approved and
D29 reworded. The owner may still change any entry; a change becomes a new or amended ADR.

## Pipeline and cost

### D1. Stage 2 never reads the raw report text

- **Decision:** Stage 2 labels the breakdown from stage 1's structured extract (what the person did,
  expected and saw) and the reporter's optional "what happened?" choice. It never reads the report
  text itself.
- **Why:** Stage 2's output feeds coding agents and fix prompts. The air gap that keeps a
  reporter's raw words out of fix prompts (prompt injection, private data) predates the framework,
  and the breakdown stays inside it.
- **Evidence:** On 50 reports, reading the full text instead of a summary moved some labels toward
  `mis`, so the gap costs some accuracy ([validation.md](validation.md), Limits). The System One
  model (Jev) reads up to 6,000 characters of the description, a difference the review raised (P1-7)
  and that is not yet resolved or measured.
- **Written in:** ADR 0131 Consequences; validation.md Limits.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. The air gap stays. Open: Jev (shadow, flag ebt_sys1_shadow) reads up to 6,000 characters of the description and sends them to its upstream; P1-7 is still unmeasured.
- **Update (2026-12-24):** the Jev half is closed: the shadow was removed, so nothing reads the description beside Stage 2.
- **Owner:** accept / change

### D2. +23% Stage 2 input accepted over the plan's 15% budget

- **Decision:** With `ebt_v1` on, a Stage 2 call reads about 670 more input tokens (+23% on the
  golden case, about $0.002 a call), over the plan's 15% budget.
- **Why:** Reaching 15% meant dropping the structured layer trace (hypothesis, prediction, test),
  which N7 needs. The schema was trimmed instead: reversibility, harm, journey stage and relation
  are not asked of the model, and `intent` is taken from stage 1 at no token cost.
- **Evidence:** Measured 2026-12-08. Logged classification spend is about $0.56 in 30 days; the
  largest model spend is the fix review, about $25 in 30 days (ADR 0133 Consequences).
- **Written in:** ADR 0131 Consequences; `packages/server/supabase/functions/_shared/classify-stage2-schema.ts`;
  `packages/server/supabase/functions/_shared/experience-writeback.ts`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm, corrected. In the 30 days to 2026-12-11, Stage 2 spent $0.78 over 190 calls (about 2,300 input tokens each) and the fix review $27.33 (llm_invocations). Classification is still under 4% of model spend.
- **Owner:** accept / change

### D3. Stage 2's model follows the project's AI provider (`gpt-6.1-terra`)

- **Decision:** Stage 2 runs on the project's provider. Since the org moved to OpenAI on 2026-10-31,
  that is `gpt-6.1-terra`. The plan's "cheapest model that passes" is applied within the provider.
- **Why:** Switching provider for one stage is an owner decision under ADR 0089, not a side effect.
- **Evidence:** `gpt-6.1-terra`: run-to-run κ 0.83, κ 0.86 against the four-model consensus (bar:
  0.8 and 0.6). `claude-haiku-5-5` scored higher (κ 0.91) and would be the pick on Anthropic. It was
  the one OpenAI model tested ([validation.md](validation.md)).
- **Written in:** ADR 0131 Consequences; validation.md "Candidate models for stage 2".
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer gave no recommendation (the candidate is an Anthropic model)
- **Lead's answer (2026-12-11):** confirm, corrected. All 190 Stage 2 calls in 30 days ran on gpt-6.1-terra. The golden record (ADR 0089) measures claude-sonnet-5-5, with gpt-6.1-terra only as its fallback, so the model production runs has no golden score of its own. Recording it is the follow-up ADR 0089's 2026-12-09 note names.
- **Owner:** accept / change

### D4. `ebt_v1` starts on the owner's own apps only

- **Decision:** The breakdown classification ships behind release flag `ebt_v1`, on ring 0 (the
  owner's apps) first.
- **Why:** ADR 0122's rings: a change to what the pipeline writes soaks on the owner's apps first.
- **Evidence:** On 2026-12-08 only about 3 of about 360 reports a week reached stage 2 (review P0-1). In the 7 days to 2026-12-11, 67 of 337 reached it, and 282 of 337 (84%) carry a breakdown: 189 from a first read, 62 from the check rule and 31 from Stage 2. The Judge page's Promise health
  shows the coverage.
- **Written in:** ADR 0131 Consequences.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm, corrected. The flag must be promoted or removed by 2027-01-07 (its removeBy; check-ring-flags fails CI after that).
- **Owner:** accept / change

## Data and words

### D5. `reporter_kind` values differ from the plan

- **Decision:** Who reported a bug is computed, never asked, as `end_user`, `operator`, `agent` or
  `machine`. The plan named `end_user`, `owner` and `agent_audit`.
- **Why:** `operator` covers any project member, not only the owner; `machine` separates alarms
  (Sentry and the like) from people. A form field would be skipped or guessed.
- **Evidence:** `packages/server/supabase/functions/_shared/reporter-kind.ts` sorts from what ADR
  0124 already records (membership, automated sessions, API keys). Rows from before 2026-12-07 wait
  for a backfill (promise-map N7 Gaps).
- **Written in:** ADR 0131 Consequences and Rejected.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. Production's reports_reporter_kind_check allows exactly the four values; no report in the last 7 days lacks one.
- **Owner:** accept / change

### D6. No new tables, enum or state machine for the framework

- **Decision:** The breakdown is two code columns (`eb_primary`, `eb_secondary`), the reporter's `reporter_feeling` and one `experience` jsonb on reports, with CHECKs, plus show-only `fix_reviews.experience`, not a
  Postgres enum and about fifteen columns. The repair axes are a derived view (`report_repair`). No
  second "AI promise" state machine (plan §G.3), no new status labels or simple/advanced mode (plan
  §10.4, §10.5), no three new MCP tools (plan §9.7).
- **Why:** An enum cannot drop a value if the taxonomy shrinks. A second state machine would show
  two answers beside `bug_state` and `fix_decisions`. New labels contradict ADR 0118's four words.
  ADR 0075 keeps the MCP core set small, so the fields and a `breakdown` filter went on the existing
  tools.
- **Written in:** ADR 0131 Rejected.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm, corrected.
- **Owner:** accept / change

### D7. A reporter with no deploy signal hears after 7 days

- **Decision:** An app that never reports deploys cannot prove a fix Live, so 7 days after a fix
  ships the reporter is told "A fix for your report was merged 7 days ago. Tap to tell us if it works for you." A person
  marking a report fixed by hand still sends at once. Reports from machines get no notice.
- **Why:** A reporter must never wait for a Live signal that cannot come.
- **Evidence:** `packages/server/supabase/functions/_shared/reporter-fix-notice.ts`; the Promise
  health route counts any "fixed" notice sent before the fix was live (N4, bar 0).
- **Written in:** ADR 0131 Consequences; [repair.md](repair.md).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm, corrected (the quoted message).
- **Owner:** accept / change

## Judgement and oversight

### D8. Experience criteria went into the fix review, not the judge

- **Decision:** The plan's fix-quality criteria for `judge-batch` (plan §9.6) went into the fix
  review instead (does the fix restore the flow, does it add a breakdown), shown only, without
  changing the verdict for four weeks.
- **Why:** The judge grades triage, not patches.
- **Written in:** ADR 0131 Rejected.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D9. "Start a fix" stays gated on "Diagnose only" (F29)

- **Decision:** A fix a person asks for still needs the app's autonomy dial off "Diagnose only"
  (ADR 0075 §5). Only the words changed: the setup step reads "Allow fixes when you ask" and links
  to the dial, never "Turn on Autofix", because a fix by hand never needs automatic fixes.
- **Why:** ADR 0075 makes "Diagnose only" the default for new projects; lifting the gate for asked
  fixes would change that ADR.
- **Evidence:** Live walk 2026-12-09, F29: the owner read "Turn on Autofix" as needing automatic
  fixes. `apps/admin/src/lib/dispatchSetupSteps.ts`;
  `packages/server/supabase/functions/api/routes/project-integrations.ts`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. The gate stays: the API still refuses an asked fix while the dial is on "Diagnose only".
- **Owner:** accept / change

### D10. No release flag for the diff-read gate

- **Decision:** A high-risk AI fix merges only after a person read its diff, in every app at once,
  with no ring flag and no owner override.
- **Why:** ADR 0122's flag falls back to today's behaviour on a failed read, and today's behaviour
  was "merge unread", so a flag would open the gate it carries. A reason is not a read, so no
  override.
- **Evidence:** Promise health counts high-risk fixes merged with nobody reading the diff (N6, bar 0).
- **Written in:** ADR 0132 Rejected.
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. The gate stays: an unread high-risk diff is a refusal no override reaches (gated-merge.ts).
- **Owner:** accept / change

### D11. The thresholds for fixes with no person

- **Decision:** δ = 0.1 with Bonferroni over kinds; τ = 0.5 for automatic fixes and lanes, 1/3 for
  spend-down; the Fix offer's break-even 1/3; n ≥ 30 and at least 3 projects; hysteresis 0.05.
- **Why:** The break-even ratios are judgements: an unrequested PR costs half of what a shipped fix
  saves; a wasted try a person asked for costs a third.
- **Evidence:** ADR 0134 Context and Consequences (60-day counts, AUC of the model's number 0.49 to
  0.60).
- **Written in:** ADR 0134 Decision 3 and 4.
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. The code's STRATA_RULES match every number above. The ratios remain judgements for the owner to weigh.
- **Owner:** accept / change

### D12. Stage 2's "ambiguous" veto stays (2026-12-09)

- **Decision:** Fixes with no person still never start on a report Stage 2 called ambiguous (below
  0.5), although the model's number gates nothing else.
- **Evidence:** Last 60 days: at 0.5 or more, 175 of 427 fixes shipped (41.0%); below 0.5, 3 of 25
  (12.0%), with an exact two-sided 95% upper bound of about 31%, below 41%. The nightly fit now
  stores the split on its cron run, and Promise health shows it. The nightly fit of 2026-12-10 (shipped clean): confident 167 of 354 (47.2%), ambiguous 2 of 13 (15.4%, exact upper bound 45.4%). Why these differ from the counts above is not established.
- **Written in:** ADR 0134 "Evidence for the ambiguous refusal (2026-12-09)": re-measure monthly,
  drop the veto once the upper bound reaches the confident rate.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm, corrected. The veto stays. On the newest nightly fit the margin is 1.8 points; the day the upper bound reaches the confident rate, dropping the veto comes to the owner as a new decision, not as the lead's.
- **Owner:** accept / change

### D13. Jev stays in shadow until its promotion conditions are met

- **Decision:** The System One model labels breakdowns beside Stage 2 and acts on nothing. Its
  "none of these" answer routes nothing until reworded (it fired on 38% of reports). The promotion
  conditions and one threshold (τ = 0.9, δ = 0.1, "judgements") are set in ADR 0138.
- **Evidence:** [validation.md](validation.md), "A System One decision model (Jev)".
- **Written in:** ADR 0133 Rejected; ADR 0138.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. Jev acts on nothing. The 38% is its "none of these" answer on the 50-report sample; its production rate has not been re-measured.
- **Update (2026-12-24):** ended. The shadow and the Label blind queue were removed: nobody will give the 200 labels (ADR 0138, addendum).
- **Owner:** accept / change

### D14. "Fixed" is "Live" until confirmed, for the console and the reporter (2026-12-09; changed the same night, review r2)

- **Decision:** The console says Live below E4 and Confirmed at E4. The reporter never hears "fixed"
  before they confirm it: merged → "Fix merged — we'll tell you once it's in the app"; live →
  "A fix is now in the app — does it work for you?"; merged 7 days ago with no deploy signal → "A fix
  for your report was merged 7 days ago. Tap to tell us if it works for you."; a person closed it as
  fixed → "The developer made a fix for your report. Does it work for you now?" (en, ja, es, th, zh;
  widget, email, push, toast, timeline, the console's reporter view). Only the reporter's "it works"
  (`verified`) says fixed. A person closing as fixed while the shipped fix is not live yet sends
  `merged`.
- **Why:** The first version still told the reporter "Fixed — does it work for you now?" at Live, and
  3 reporters heard "fixed" minutes before the fix was live (code from before the merged/fixed split,
  live since 2026-12-09 13:53).
- **Written in:** `packages/core/src/reporter-ui.ts`, `packages/server/supabase/functions/_shared/reporter-copy.ts`,
  `_shared/reporter-fix-notice.ts`; guards `packages/core/src/reporter-ui-done-words.test.ts`,
  `packages/server/src/__tests__/reporter-done-words.test.ts`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("fix them all", 2026-12-09), adopting review r2's recommendation
- **Consulted:** the owner's reviewer (review r2 recommended the change)
- **Lead's answer (2026-12-11):** confirm, corrected (the merged message).
- **Owner:** accept / change

### D15. Promise health's states and bars (2026-12-09; changed the same night, review r2; rev 2 on 2026-12-10, review r3)

- **Decision:** A metric reads Needs you when its value over its own window misses its bar, however
  old its newest row; OK when it has a value, meets its bar (or has none) and was measured in the last
  7 days; Not checked when nothing computes it, its read failed or its window had nothing to measure.
  **A measured zero is a value.** A promise reads Needs you when any metric does; OK only when every
  computed metric is OK; otherwise partly checked, shown with the shared word "Not checked" and
  "N of M checked" on its row (ADR 0118 keeps four status words). **Rev 2 (review r3 P1-3):** a metric
  nothing computes yet is *planned*: it stays on the page saying "Planned" and is left out of its
  promise's state and of M, so a promise whose computed metrics all pass reads "OK · 1 planned"; a
  promise with no computed metric is Not checked. Breakdown counts show "first read X · checked Y",
  and a code count is held only to checked breakdowns other than `none`. Bars: breakdown coverage and intent share ≥ 80%; no reporter told "fixed" before live; no
  high-risk fix merged unread; AI fixes regress no more than hand fixes (10 watched each); the
  ambiguous veto's evidence holds; the grader agrees with ≥ 80% of the last 14 days' diagnoses; no
  end user's report closed without a fix and without a word (30 days).
- **Why:** The first version read OK when a value existed, so N1 showed Not checked at 0% and N7 read
  OK with 1 of 4 metrics measured while the grader agreed with 0 of 15. That was a `mis` on the page
  meant to catch them. Rev 2: the strict rule then left every promise Not checked forever (N2's rage
  rate needs an SDK event), hiding that N1 measured 94% against an 80% bar, and an always-on warning
  teaches people to stop reading it.
- **Written in:** `packages/server/supabase/functions/_shared/promise-health.ts`,
  `_shared/judge-agreement.ts`, `apps/admin/src/lib/promiseHealth.ts`; [promise-map.md](promise-map.md).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("fix them all", 2026-12-09; "implement for me", 2026-12-10), adopting reviews r2 and r3's recommendations
- **Consulted:** the owner's reviewer (reviews r2 and r3 recommended the changes)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D18. Check findings are "No experience impact" by fixed rule (2026-12-09)

- **Decision:** Findings from Mushi Mushi's own checks (the security check, security advisories,
  library updates) get the breakdown `none` ("No experience impact") by a fixed rule when they are
  filed, with no model, and the evidence line "A check found this; nobody ran into it". AI scan
  findings get no rule: they can describe a real flow break, so they wait for Stage 1 and, if they
  never reach it, count as having no breakdown. The Stage 1 backfill stamps the last 7 days' check
  findings the same way.
- **Why:** They describe the code, not a moment someone lived through, so no person's flow broke.
  Without a code they were 90 of the 316 Bugs-list reports in the week to 2026-12-09, which kept
  breakdown coverage under the 80% bar however well the pipeline did. Counting them as "none" says
  what is true; leaving them out of the count would have hidden them.
- **Written in:** `breakdownForCheckFinding` in
  `packages/server/supabase/functions/_shared/experience-breakdown.ts`,
  `stampCheckFindingBreakdown` in `packages/server/supabase/functions/_shared/experience-writeback.ts`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. The 90-of-316 figure was not re-measured.
- **Owner:** accept / change

### D19. Mushi Mushi does not read a contract's `reality` block yet (2026-12-09)

- **Decision:** The experience contract's `reality` block (consistency, read-your-writes, the
  displays and their source of truth) stays a design aid in the host app's repo. The skills lint
  checks it; Mushi Mushi does not read it.
- **Why:** Contracts live in the host app's repo, and no app has written one yet, so a reader would
  have nothing to read. The same promise is already checked from the outside: `mis` reports, the
  Home "Where flow breaks" grid and the one-source checks (ADR 0118) catch a display that
  disagrees. Build the reader when the first app commits a contract.
- **Written in:** [experience-contract.md](experience-contract.md); review answer P2-15.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D20. E4: Sentry is the only stop signal; an acceptance check counts when it failed first and a person approved it (2026-12-09; changed the same night, review r2)

- **Decision:** Only Sentry counts as a stop signal (quiet 72 h after live). An acceptance check made
  from a report's acceptance criteria counts for E4 only when (1) a person approved it — the person
  who made it from the bug page, or an approval from review or QA Coverage by a signed-in console user
  (an API key can run a check but never makes it count) — and (2) its first result, the first passed
  or failed cloud run after its script last changed, was a failure before the fix's `live_at`, and it
  passed after with no failure since. Error, timeout and skipped runs are not results; editing the
  script, address or runner clears the first result and the approval. A check's failures always
  count against the fix. One check per report, at most 10 made a day per app. Made from the bug page,
  or at triage when the app chose Review or Auto in Settings → Web tools → Acceptance checks (default
  Off; owner or admin).
- **Why:** A check that never failed cannot tell the bug from the fix (a falsifiable check). In Auto
  the reporter's own words write the check, so a person's approval is what keeps a check written
  from a report from confirming its own fix. Other stop signals (CloudWatch, rage clicks) have no
  per-report link yet.
- **Written in:** `packages/server/supabase/functions/_shared/acceptance-check.ts`,
  `_shared/assessment.ts` (`baselineFalsifies`), `_shared/live-proof.ts`, migration
  `20261216123700_report_acceptance_checks.sql`; ADR 0139.
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("fix them all", 2026-12-09), adopting review r2's recommendation
- **Consulted:** the owner's reviewer (review r2 recommended the change)
- **Lead's answer (2026-12-11):** confirm, tightened. The rule stands, and the approval that lets a check count now needs the same person check as every other person decision (D29): agent accounts and automated consoles are refused, and a fresh authenticator or passkey check is required. Approvals made before 2026-12-11 keep counting.
- **Owner:** accept / change

### D21. The Stage 2 EBT prompt of #1435 is approved under ADR 0089 (2026-12-09)

- **Decision:** The lead signs as the approver ADR 0089 names, on the owner's delegation ("decide
  for me please", 2026-12-09), for the Stage 2 prompt and schema, golden set rev 2 and the judge
  prompt as shipped in #1435.
- **Why:** The evidence ADR 0089 asks for is recorded: `_shared/prompt-golden/eval-record.json`
  (2026-12-08, stage 2 score 1.0), the agreement test in [validation.md](validation.md) (κ above
  every bar on the extract) and 4 weeks of show-only output before any verdict changes. No version
  changes with this approval.
- **Written in:** ADR 0089; `packages/server/supabase/functions/_shared/prompt-golden/eval-record.json`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** accept. Approved by the lead as ADR 0089's approver on the owner's explicit delegation of 2026-12-11. Evidence: the golden record of 2026-12-10 scores stage 2 at 0.9855 (floor 0.7, previous 0.971) and stage 1 at 0.975, and CI checks that it was made from today's prompt files. Gap: the eval measures the default Claude models, while production Stage 2 runs gpt-6.1-terra (D3); measuring the OpenAI path is a follow-up.
- **Owner:** accept / change

### D22. A hold clears only with a person's decision (2026-12-09; changed 2026-12-10, review r3)

- **Decision:** A fold agent's "Resolved <id>" line no longer clears a held fix. The agent may say
  why it thinks the hold is resolved; the hold clears only with a decision verified as a person's (D29: a fresh check in the console; an API key or an agent account never counts). A batch that carries a held member without one fails its
  Mushi check, and a high-risk member also needs ADR 0132's evidence (a person read its diff).
- **Why:** A hold is the gate where a person keeps the judgement (N6). If the agent that made the
  batch can lift it, it is no gate: in the 31 days to 2026-12-10, 202 held fixes shipped inside batches
  with no person's decision, 45 of them touching a high-risk path (review r3 P0-2).
- **Written in:** `packages/server/supabase/functions/_shared/fold-holds.ts`,
  `_shared/pr-check*.ts`, `_shared/fix-merge.ts`; ADR 0124 amendment 2026-12-10.
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("be Kenji … implement for me", 2026-12-10)
- **Consulted:** the owner's reviewer (review r3 recommended the change)
- **Lead's answer (2026-12-11):** confirm, corrected. The code is stricter than the words: only a verified person decision (D29) clears a hold.
- **Owner:** accept / change

### D23. Stage 2 may read the file paths from an error's stack (2026-12-09)

- **Decision:** Stage 2's fenced Sentry context lists the repo files in the error's stack. Only ASCII
  identifier-shaped paths and names pass (no spaces, at most 200 characters); the raw stack text stays
  behind the air gap (ADR 0133). Stage 1 shows up to two stacks (repo files first, 8 frames or 800
  characters each), and the judge reads the same files line.
- **Why:** No model ever saw a stack: Stage 1 kept only each console line's message, Stage 2 saw only
  Stage 1's output, and the judge's slice was too short. That is why a Sentry error's area was so
  often unknown. Breadcrumbs already enter the same fence; a hostile path is in the injection corpus.
- **Written in:** `_shared/sentry-frames.ts`, `_shared/stage1-prompt.ts`, `_shared/stage2-prompt.ts`,
  `_shared/judge-prompt.ts`.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D24. Server log errors stay without a stack for now (2026-12-09)

- **Decision:** `attachStacktrace` stays off for `log.error` → `captureMessage` (122 Sentry reports in
  60 days had no stack for this reason). Bundled stacks (68 reports) need source maps in the host apps.
- **Why:** Turning it on regroups existing Sentry issues by stack instead of message, a one-time burst
  of new issues and reports. The `extra` fields and tags already reach the report. Revisit when the
  Sentry quota and the triage budget can take the burst.
- **Written in:** `packages/server/supabase/functions/_shared/sentry.ts` (`ensureSentry`).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D25. glot.it's Screens check stays signed out for now (2026-12-10)

- **Decision:** No test-account hook for glot.it yet. Its Screens check photographs real app pages
  signed out (17 of 25 scored on 2026-12-09, no onboarding wall), which answers the owner's report
  that Screens showed onboarding instead of the app.
- **Why:** A signed-in check needs glot.it to create test users in its own production database
  through a hook (`docs/operators/` test-account hook). That is a change to another app's sign-up
  path and its user table, with its own review; the signed-out pages already cover the screens the
  owner asked about. Revisit when glot.it adds signed-in-only features worth photographing.
- **Written in:** `packages/server/supabase/functions/_shared/test-account-hook.ts` (the hook glot.it
  would implement).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("decide for me", 2026-12-09)
- **Consulted:** none
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D26. "Rage clicks per 1,000 sessions" is counted by the web SDK per session (2026-12-10; rev the same day)

- **Decision:** The web SDK counts rage clicks per session in memory (a number only, never which
  element, text, address or position) and sends the total with the session's own requests: 0 on
  session_start, the running total on a heartbeat or session_end (`end_user_sessions.rage_clicks`,
  NULL = the session did not count). It counts whether or not the rage-click prompt is on, before the
  prompt's fatigue rules, under the same gate as sessions, and nothing while analytics consent is
  denied; hosts turn it off with `analytics.rageCounts: false`. N2 = rage clicks / human sessions that
  counted × 1,000 over 7 days, shown with its denominator and no bar until enough sessions report.
  React Native and dead clicks are not counted (no detector).
- **Why:** The first version waited ("Not computed yet"): sessions were counted, but a rage click was
  recorded only when the person then sent a report, and Sentry's rage-click signals count Sentry's
  own sessions (0 in 30 days). A rate from those would invent a numerator. A total per session, not
  one request per click, keeps the SDK quiet and a lost or repeated request from double-counting.
- **Written in:** `packages/web/src/rage-count.ts`, `packages/core/src/session-tracker.ts`
  (`payloadExtra`), `packages/server/supabase/functions/api/routes/sessions.ts`,
  `_shared/promise-health.ts`; migration `20261216170500_session_rage_clicks.sql`;
  [promise-map.md](promise-map.md).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("decide for me", 2026-12-09; "implement for me", 2026-12-10)
- **Consulted:** the owner's reviewer (review r3 P2-1 asked for a per-session count)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D27. A monitoring event is "No experience impact" only when no person was affected (2026-12-10)

- **Decision:** A report from monitoring (Sentry and the like, no reporter) gets the breakdown `none`
  only when no person's experience was touched: a background or server job with no user-facing
  request, or Sentry counts no affected user. When the event hit a user-facing route or Sentry counts
  at least one affected user, it gets the code for what that person would have experienced, by the
  usual decision order, with evidence at most "machine signal" (provisional). Stage 1 and the grader
  follow the same rule; the golden sets carry one case of each.
- **Why:** Production's 36% breakdown agreement (review r3 P0-1) was mostly this disagreement: 17 of
  the 21 first reads the grader saw were Sentry events, and it called most of them `none` while
  Stage 1 named a break. On the 50-report sample the grader agrees with 76% of first reads read from
  the report text, so the gap was a missing rule, not a bad model.
- **Written in:** `packages/server/supabase/functions/_shared/monitoring-impact.ts`
  (`MONITORING_BREAKDOWN_RULE`, the one wording that Stage 1, Stage 2 and the grader all use; a test
  keeps them equal), `_shared/judge-prompt.ts`, `fast-filter/stage1-prompt.ts`; Sentry's affected-user
  and event counts are stored at ingest (`sentryUserCount`, `sentryEventCount`) and shown to the
  prompts, an unknown count said to be unknown, never 0; [validation.md](validation.md). An unhandled
  error alone is not `dead`: only one shown to stop the page (an error boundary or a retry leaves a
  next step).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("implement for me", 2026-12-10)
- **Consulted:** the owner's reviewer (review r3 asked which basis the grader uses)
- **Lead's answer (2026-12-11):** confirm.
- **Owner:** accept / change

### D28. A batch carrying an undecided held fix fails the Mushi check in every mode but Off (2026-12-10)

- **Decision:** When a batch pull request carries a fix the AI review held (hold or fix first) and no
  person has chosen "I read it: fine" for that fix's current commit in the console, the Mushi check
  fails, in Report only too. Other findings keep following the app's mode. Off still posts nothing.
- **Why:** All 8 apps that shipped batches run the check in Report only, where a held fix only got a
  neutral mark and the merge went through: 202 held fixes shipped that way in 30 days, 49 of them
  touching high-risk areas. A hold on a Mushi Mushi fix is Mushi Mushi's own person check on its own
  work, not the customer's policy for their pull requests, so it does not wait for the app to switch
  the whole check to Block.
- **Written in:** `packages/server/supabase/functions/_shared/pr-check.ts` (`conclusionFor`),
  `_shared/fold-holds.ts`; the changelog's upgrade note says how to turn it off (set the Mushi check
  to Off, or decide the fix in Fixes › Shipped past a hold).
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("implement for me", 2026-12-10)
- **Consulted:** the owner's reviewer (review r3 P0-2)
- **Lead's answer (2026-12-11):** confirm, corrected. The gate stays. The high-risk count (49) disagrees with D22's (45) for the same 202 fixes; see D22.
- **Owner:** accept / change

### D29. A decision counts as a person's only with a fresh second-factor check (2026-12-10; reworded 2026-12-11)

- **Decision:** An action that counts as a person's decision (a held fix's "I read it: fine" or
  "Needs a fix", Merge anyway, a person's diff read for a high-risk fix, Judge Accept or Keep, any console decision stored as a person's) needs a Supabase Auth MFA check in
  the same browser within the last 120 seconds: a 6-digit code from the owner's authenticator app,
  or a passkey with user verification where the auth server allows it (hosted Supabase answered
  "Enabling of MFA with WebAuthn not currently supported" on 2026-12-10, so the hosted console
  uses the authenticator app; Supabase's own "new factor" emails are on). One check covers one
  decision, or one set the owner picked in one dialog. A console action without a check is still
  recorded, as "console, not verified", and never counts as a person anywhere. Clearing a hold,
  Merge anyway and the ADR 0132 diff read are refused without a check. A newly added passkey or
  code app does not count for 24 hours, or until the owner confirms it from the notice. Rows from
  before the deploy keep their stored value and count as not verified.
- **Why:** The four "Person" decisions on mushi-mushi in the 30 days to 2026-12-10 (closing #1417,
  #1444, #1445 and #1447 on 2026-12-09) were made by the lead, an AI agent, through the owner's
  stored console profile; `navigator.webdriver` did not catch it (the ADR 0124 known gap). Browser
  automation can make a virtual authenticator with its own keys, but cannot use the owner's passkey,
  whose key stays in the device, nor read the codes on the owner's phone. A check costs a few
  seconds against 3–5 minutes of reading a diff. The owner chose (2026-12-10) to ask for the
  second step at sign-in too, so a check never signs out their other sessions, and to give the
  lead its own console account, recorded as an agent.
- **Known gap:** an agent in full control of the page could swap what is sent while the owner
  answers the check; the console shows what was recorded afterwards. An authenticator app's QR
  code is on screen once at enrolment, so an agent watching then could copy it: the alert emails
  and the 24-hour wait are the guard. A confirmation on the
  owner's phone is the next step if that is not enough. On hosted Supabase the check is a 6-digit code, which an agent controlling the page could relay as the owner types it (NIST SP 800-63B-4: codes typed by hand are not phishing-resistant).
- **Written in:** ADR 0124 (amended), the person-proof check in the api and the console's "Verify
  it's you" dialog; [review-2026-12-10-r4-answers.md](review-2026-12-10-r4-answers.md).
- **Status:** proposed — awaiting the owner's own acceptance (owner's review r4 §6.4, 2026-12-15: these six bind the agents themselves). The rule stays in force meanwhile. Before: accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("/research … if still unsure", 2026-12-10)
- **Consulted:** the owner's reviewer (review r4 R4-2)
- **Lead's answer (2026-12-11):** confirm, reworded. The gate stays; the heading now says what the code accepts: a fresh authenticator code or passkey (person-proof.ts). On hosted Supabase that is always the authenticator code, which NIST SP 800-63B-4 (read 2026-12-11) does not count as phishing-resistant; a phishing-resistant option (passkeys) follows when the platform allows it.
- **Owner:** accept / change

### D30. Decisions left proposed for 14 days come back to the owner (2026-12-10)

- **Decision:** Every decision in this file still "proposed" shows in the operator's Home under "Needs you", with how many wait, how many are over 14 days, and a link to the oldest (amended 2026-12-11). Only the
  operator (the owner of the Mushi Mushi project) sees it; customers never do. Nothing is reverted
  when the 14 days pass: the owner is shown it again. This file stays the source; the console reads
  a list generated from it at build time.
- **Why:** 28 decisions were running as made while none was accepted; a proposal nobody answers
  becomes a decision by default (review r4 R4-3).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation ("/research … if still unsure", 2026-12-10)
- **Consulted:** the owner's reviewer (review r4 R4-3)
- **Lead's answer (2026-12-11):** confirm, corrected (the text now matches the amendment).
- **Owner:** accept / change
- **Amended 2026-12-11 (review r7 S5, lead, on the owner's delegation):** the row counts every decision still waiting and says how many are over 14 days, and it leads Needs you with the person's other gates instead of sitting below the bugs.

### D31. "Likely to need a person" is judged by the fix's risk, and a low-risk hold is the agent's work (2026-12-16, amended 2026-12-17)

- **Decision:** For the attention budget (release flag `attention_budget`), a fix Mushi Mushi
  would start on its own is judged by what its report says and the files it names (the quality
  gate's one risk rule; ADR 0102, amended 2026-12-17). A report about tax, accounting, money or who
  may see whose data is high risk whatever files it names:
  - **high risk**, or a security finding: always likely to need a person;
  - **no file named**: unknown, so always likely. Unknown is never treated as low;
  - **low risk**: likely when half or more of the app's last 30 reviewed fixes for low-risk reports
    needed a person. Fewer than 10 such fixes is no record yet, so it counts as likely.

  A past fix needed a person when it was high or unknown risk, or when the AI review held it and it
  was not low risk. Its risk is the stricter of its files' and the review's own; when no file list
  is stored, the stored expectation contract's risk and the review's stand in. "Fix first" is the
  agent's work. A medium-risk hold keeps its old rule: it counts as a person's read while it is open,
  and Decide for me, where it is on, closes it six hours after the review. The reading time is the 10-minute high-risk floor. Supervision debt counts held
  high-risk fixes nobody read since they shipped (Sign-offs) and open pull requests that wait for a
  person by the same rule, each at its reading-time lower bound, across the owner's apps.
- **Amended by ADR [0142](../adr/0142-reading-time-is-compared-with-new-reading.md) (Proposed,
  2026-12-17):** the weekly time is compared with the week's new reading, not with supervision debt,
  which is shown and never compared. A security finding is high risk whoever filed it.
- **The owner's decision:** the owner chose the option "Back to the agent" on 2026-12-17, from a
  question the lead wrote. The option means that a low-risk fix the reviewer holds goes back to the
  agent for two tries. If it still fails, the pull request is closed and the report goes back in the
  queue, so it never lands on the owner's reading list. High-risk fixes always wait for the owner.
- **Limits:** two rounds of review changes per pull request (ADR 0032), and two fix attempts per
  report on every automatic path (`report-auto-budget.ts`). After that the report stays open and
  Mushi Mushi starts nothing more on it until a person does, or it is reopened.
- **Why:** judged per app, a copy fix inherited the record of database fixes. On 2026-12-16 every
  one of the owner's nine apps counted as likely, so no fix started, low-risk ones included.
- **Written in:** `packages/server/supabase/functions/_shared/fix-risk.ts`, `report-risk.ts`, `risk-words.ts`,
  `attention-budget.ts`, `attention-budget-db.ts`; ADR 0032, 0055 and 0124, amended 2026-12-17.
- **Status:** accepted — the risk rule and the low-risk path by the owner, 2026-12-17; the share
  (50%), the window (30 fixes), the minimum (10) and the floor (10 minutes) are the lead's
- **Decision-makers:** the owner (2026-12-17); lead (Claude), on the owner's console audit of 2026-12-16
- **Consulted:** none
- **Lead's answer (2026-12-17):** the numbers are the owner's to change.
- **Owner:** accept / change

## Text and publishing

### D16. The full plan is not committed

- **Decision:** The plan stays with the owner. Its distilled rules live in `docs/experience/`.
- **Why:** It quotes report text from private apps, and this repository is public.
- **Written in:** ADR 0131 Rejected; [README.md](README.md).
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. No plan file is in the repository.
- **Owner:** accept / change

### D17. CC BY 4.0, no registration, no trademark for the framework names

- **Decision:** The framework text is CC BY 4.0. No copyright registration, not CC BY-SA, no
  trademark for "experience promise" or "Experience Breakdown Taxonomy". The "Mushi Mushi" mark is
  the one worth filing.
- **Why:** Registration adds little for text anyone may restate. BY-SA discourages teams from
  adopting it internally. The framework names describe what they name.
- **Written in:** ADR 0135.
- **Status:** accepted — by the lead on the owner's explicit delegation of 2026-12-11 ("do it for me"); the owner may still change any entry
- **Decision-makers:** lead (Claude), on the owner's delegation (2026-12-08/09)
- **Consulted:** the owner's reviewer (review r2 §5 recommended confirm)
- **Lead's answer (2026-12-11):** confirm. CC BY 4.0 asks for attribution, a licence notice and a mark of changes (§3(a)(1)), with no share-alike (§3(a)(4)); creativecommons.org legal code, read 2026-12-11. ADR 0135 records that the owner approved the free IP steps. Open: review-2026-12-09-answers.md has no SPDX header.
- **Owner:** accept / change
