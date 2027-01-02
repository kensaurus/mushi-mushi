<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0131. The experience promise: never take a user's flow away from their intent

Status: Accepted (2026-12-08). The owner said Mushi Mushi had become "haphazard and not
coherent" and asked for a framework to guide it, from the Experience Breakdown Framework plan
(v1.1, 2026-12-07), and to implement it thoroughly. The lead decided the open points on the
owner's delegation ("ADR is just a guideline: overturn it if it doesn't fit the overall
picture"). Every call the lead made on that delegation, across ADR 0131 to 0139, is listed for
the owner's review in [docs/experience/delegated-decisions.md](../experience/delegated-decisions.md).
Date: 2026-12-08
Serves promise: all (this ADR defines them)

## Context

The console and the pipeline grew one decision at a time. By 2026-12-08 there were 130 ADRs
and about 40 guard scripts and lint rules, and most of them were right: one status per bug
(0075), four status words and a comprehension guard (0118), shipped vs merged (0119), who
decided each fix (0124), safety stops and holds (0092, 0102), button kinds (0130), one job per
view. But nothing said what they were all for, so each page, guard and worker answered its own
question, and the owner kept finding the same kinds of breakage in new places:

- a reporter was told "fixed" at merge, days before the fix reached the app;
- the same count ("CI failing") was worked out in four places and disagreed;
- a page said "all OK" while a badge beside it said 5;
- there was no shared word for *how* an experience broke, only for which code threw.

The framework plan answers this with one sentence, seven promises and a taxonomy of how an
experience breaks. Before adopting it, the taxonomy was tested: four models from four vendors
classified the same 50 real reports twice each. Agreement was high (Fleiss κ 0.82 on the 13
codes, 0.83 on the 6 families; run-to-run κ 0.88 to 0.98; the lead's own labels agreed with
the consensus at κ 0.81). Numbers and method: [docs/experience/validation.md](../experience/validation.md).

## Decision

1. **The experience promise.** Every page, check, worker and fix Mushi makes serves one
   sentence: *never take the user's flow away from their intent; when it happens, make it
   visible and recoverable.* This is how we build. It does not replace the product sentence in
   VISION §1.3 (ADR 0075), which says what we sell.
2. **Seven promises**, in plain words (definitions in [docs/experience/README.md](../experience/README.md)):

   | # | Promise | One test |
   |---|---|---|
   | N1 | Intent first | Does this start from what the person was trying to do? |
   | N2 | Keep the time span | A sign within 100 ms, progress past 1 s, nothing typed or chosen is lost |
   | N3 | Tools disappear; useful seams show; breakage hands control back | Every page says its state and the next step; every error says how to recover |
   | N4 | Displays agree with each other and with reality | One number from one source; "done" only after it is true |
   | N5 | Respect body and habit | Reachable, readable, and nothing a hand has learned moves without notice |
   | N6 | Others stay visible, undoable, and people keep their judgement | Every AI or automatic action can be seen, explained and undone, and a person reads what matters |
   | N7 | Join what the user felt with what the system saw | Every diagnosis carries both kinds of evidence |

3. **Every decision names its promise.** From this ADR on, an ADR carries a
   `Serves promise: N#` line, and [docs/experience/promise-map.md](../experience/promise-map.md)
   maps each promise to its rule, its check and its metric, citing the ADRs and guard files
   that already enforce it and listing the gaps. `pnpm check:promise-map` (in `check:narrative`)
   fails when a new ADR names no promise, when the map cites a file that does not exist, or when
   a promise has no rule, check or metric. A promise that cannot be checked is not a promise.
4. **How an experience broke is a classification axis.** The Experience Breakdown Taxonomy
   (EBT: `ack wait con reg dup exp mis dead void lang hab body other none`, six families) sits
   beside `category` and `severity`, never instead of them. Definitions, the decision order and
   the border rules: [docs/experience/breakdowns.md](../experience/breakdowns.md). The console
   shows plain words ("Nothing happened", "Numbers don't agree"), never the codes.
5. **How it was repaired is a second, independent axis** (who noticed, who fixed it, which
   path, when, and what the person was told): [docs/experience/repair.md](../experience/repair.md).
   The first rule from it is already a bug fix in this release: a reporter hears "fixed" only
   when the fix is seen live (N4).
6. **Five method layers say how promises are kept**, so new work picks a method instead of
   inventing one:

   | Layer | Question | Where it lives |
   |---|---|---|
   | Repair | When it breaks, who notices, who fixes it, how? | repair.md, `fix-live.ts`, notifications |
   | Many actors | Where do the user, owner, AI, CI and review disagree? | `bug-state.ts`, `fix_decisions` (0124) |
   | Inference | How far can a diagnosis be trusted? | hypothesis → predicts → test on every layer trace |
   | Oversight | How do people keep their judgement as AI does more? | 0124 attention, [0132](0132-high-risk-fixes-need-a-person-to-read-the-diff.md) diff gate |
   | Values | Beyond not breaking, what should the end feel like? | experience contracts in host apps |

7. **Experience contracts are for host apps.** A key user action in a customer's app can carry a
   contract (intent, expectation, continuity, failures, absence, language, others, seams,
   repair; template in [docs/experience/experience-contract.md](../experience/experience-contract.md)),
   kept in that app's repository. It is a different thing from 0124's expectation contract,
   which is what one fix PR asks of its reviewer.

## Consequences

- Reviewers can ask one question of any change: which promise does it serve, and which
  breakdown does it prevent or cause?
- The pipeline gains an EBT classification (stage 2), the console a "where flow breaks" view, the
  widget an optional "what happened?" step, and MCP the same fields; see the release notes for
  what ships when.
- The `@kensaurus/skills` audits and designs use the same codes and contract, so findings from a
  skill and reports in Mushi read the same way.
- Cost, measured on 2026-12-08: with release flag `ebt_v1` on, a stage 2 call reads about 670 more
  input tokens (+23% on the golden case, about $0.002 a call). The plan's budget was 15%; reaching
  it meant dropping the structured layer trace (hypothesis, prediction, test), which is what N7
  needs, so the trace was kept. Stage 2 never reads the raw report text: the breakdown is labelled
  from stage 1's extract and the reporter's optional choice, inside the existing air gap. The flag
  starts on the owner's own apps (ring 0).
- Stage 2's model follows the project's AI provider, not a separate pick. Since the owner moved
  the org to OpenAI (2026-10-31), stage 2 runs on `gpt-6.1-terra`. It passed the bar a stage 2 model
  must meet (run-to-run κ 0.83, κ 0.86 against the four-model consensus;
  [validation.md](../experience/validation.md)); it was the one OpenAI model tested. The plan's
  "cheapest model that passes" rule is applied inside the provider in use; changing provider to
  reach a cheaper passing model is an owner decision under 0089, not a side effect of this ADR.
- A reporter is never left waiting for a Live signal that cannot come. An app with no deploy
  signal never proves a fix live, so 7 days after a fix ships the reporter gets `fixed`, worded
  as "the fix was merged 7 days ago" (`reporter-fix-notice.ts`). A person marking a report fixed
  by hand still sends `fixed` at once. Reports from a machine (Sentry and other alarms) have no
  reporter and get no notice.
- Who reported a bug is computed, never asked: `_shared/reporter-kind.ts` sorts each report into
  `end_user`, `operator`, `agent` or `machine` from the evidence 0124 already records (a member of
  the project, an automated session, an API key). The plan named the values `end_user`, `owner`
  and `agent_audit`; `operator` covers any project member, not only the owner, and `machine`
  separates alarms from people. Every breakdown count groups by it, end users first.

## Rejected

- **A new AI-promise state machine** (plan §G.3). `bug_state` (0075) plus `fix_decisions` (0124)
  already say where a fix stands and who decided it. A second machine would show two answers.
- **New status labels and a simple/advanced mode** (plan §10.4, §10.5). They contradict 0118's
  four words, and the console has no advanced mode any more.
- **Three new MCP tools** (plan §9.7). 0075 keeps the core set small; the fields and a
  `breakdown` filter go on the existing report tools.
- **A Postgres enum for the codes, and about fifteen new columns.** The repo uses text with a
  CHECK; an enum cannot drop a value if the taxonomy shrinks. The breakdown is two text columns
  plus one `experience` jsonb, and the repair axes are derived in a view, so nothing is stored
  twice.
- **Fix-quality criteria in `judge-batch`** (plan §9.6). The judge grades triage, not patches. The
  experience criteria (does the fix restore the flow, does it add a breakdown) went into the fix
  review (0030) instead, shown only, without changing the verdict for four weeks.
  *Amended 2026-12-22:* the review also says whether the cause is shown by evidence, the one check
  that would settle it when it is not, and whether the report asked for each behaviour the diff
  removes. Many held fixes were held for one of these reasons, and the person deciding had to work
  it out from the summary. It also names what the diff leaves undone, so "does it fix the
  report?" is answered yes, partly, not proven (it does what the report asks, and only the cause is
  in doubt) or no. In 20 refusals checked by hand, 9 were the last kind and all read
  "does not fix". None of this changes a verdict: an asked-for removal and an unproven cause still
  hold. These four answers are about the diff, like the findings, so the pull request comment shows
  them; the answers about the person's experience stay in the console. They need four weeks of their
  own before anyone decides whether they become a rule.
  *Amended 2026-12-24:* the line above a review counts only what must change, and names the rule when
  a rule raised the verdict. The rule about removed behaviour stays as it is: in the last 30 days it
  raised 32 reviews to fix_first, 1 of them with every removal recorded as asked for (read 2026-12-23).
  *Amended 2026-12-31 (lead agent; Kenji has not reviewed it):* a reviewer settles only what it can
  read: files, their history, results that are already there. It runs nothing from the change, so a
  check that needs the code to run stays open, is named, and shows on Sign-offs, where a person
  clears it with the decision. The rule is an instruction to the agent, not a sandbox. No second
  worker and no list of its own: 3 reviews since 22 December, and none left a check open.
  *Amended 2027-01-02 (lead agent; asked for by a reader on DEV):* an answer the reviewer looked up
  names the file and line that show it; an open check names the exact step and the result that closes
  it; a decision left to the owner comes with a suggested answer. Wording only: no field, rule or
  verdict changes.
- **People filling in who reported a bug.** It is computed from evidence (see Consequences); a
  form field would be skipped or guessed.
- **Committing the full plan.** It holds report text from private apps and this repository is
  public. The distilled rules live in `docs/experience/`; the plan stays with the owner.
- **Philosophy in the product.** The framework draws on phenomenology and HCI research; that is
  why it is shaped this way, and it stays in docs/experience/README.md's "Why". Product copy uses
  everyday words (ADR 0084).
