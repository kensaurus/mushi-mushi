<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Validation: is the taxonomy applied the same way?

A taxonomy is only useful if different raters put the same report in the same place. Before
building it into the pipeline ([ADR 0131](../adr/0131-the-experience-promise-and-seven-promises.md)),
it was tested with several models as independent raters.

## Method (2026-12-08)

- **Items:** 50 real bug-report summaries from 6 apps, stratified by a first-pass label, with the
  examples used to write the definitions left out. The summaries stay private (they describe
  private apps); only the numbers are here.
- **Raters:** one model from each of four vendors, through OpenRouter: `anthropic/claude-sonnet-5.5`,
  `openai/gpt-6.2-sol`, `x-ai/grok-4.7`, `google/gemini-4-hydrogen`. Each saw only the rubric and
  the summaries, never another rater's answer.
- **Runs:** two per model, the second with the items shuffled, so order effects show up as
  disagreement.
- **Consensus:** majority of the four first runs. Seven items had no majority.
- **Tool:** [`tools/ebt-judge/`](../../tools/ebt-judge/) (runner) and the original kit's scorer.

## Results

| Measure | Result | Bar | |
|---|---|---|---|
| Agreement between raters, 13 codes (Fleiss κ) | 0.82 | ≥ 0.6 | pass |
| Agreement between raters, 6 families (Fleiss κ) | 0.83 | ≥ 0.7 | pass |
| Krippendorff α, codes / families | 0.83 / 0.83 | | |
| Same model, run 1 vs run 2 (Cohen κ) | 0.88 to 0.98 | ≥ 0.8 | pass, all four |
| First-pass labels vs consensus (Cohen κ) | 0.81 | ≥ 0.6 | pass |
| `none` share of consensus | 9% | ≤ 20% | pass |
| `exp` share of consensus | 12% | ≤ 25% | pass |

Pairwise Cohen κ between raters ranged from 0.79 to 0.86.

**Consensus distribution:** `mis` 26%, `body` 19%, `lang` 19%, `exp` 12%, `none` 9%, `void` 7%,
`dead` 7%, `wait` 2%. The largest single group is displays that disagree with each other or
with reality, which is why N4 is its own promise.

**Most-split pairs:** `dead` ↔ `exp` (3 items), then `con` ↔ `exp`, `ack` ↔ `exp`, `exp` ↔ `reg`
(2 each). Border rule R5 in [breakdowns.md](breakdowns.md#border-rules) was added for the first.

## Candidate models for stage 2

Two cheaper models were run the same way and compared with the consensus (not counted in it):

| Model | κ vs consensus (codes) | κ vs consensus (families) | Run-to-run κ |
|---|---|---|---|
| `anthropic/claude-haiku-5.5` | 0.91 | 0.91 | 0.90 |
| `deepseek/deepseek-v4.1-flash` | 0.78 | 0.82 | 0.86 |
| `openai/gpt-6.1-terra` (stage 2 in production) | 0.86 | 0.87 | 0.83 |

A model used for stage 2 classification must reach run-to-run κ ≥ 0.8 and κ ≥ 0.6 against the
consensus. All three pass. Stage 2 runs on the project's AI provider, so the model is chosen
within that provider. On OpenAI (the org's provider since 2026-10-31) the one model tested,
`gpt-6.1-terra`, passes, and it is the one in production. Haiku 5.5 scored highest and would be
the pick on Anthropic; switching provider for it is an owner decision under ADR 0089.

## A System One decision model (Jev)

TypeSafe's Jev 1.14 (`typesafe/jev-1.14-20261014`, through OpenRouter's Decisions API) answers with
probabilities over fixed options instead of text. Run on the same 50 summaries, one request each,
compared with the four-model consensus (43 items):

| Measure | Result |
|---|---|
| Its single "which kind?" answer agrees with the consensus | 81% |
| The same codes asked as 14 yes/no gates, applied in decision order | 72% (gates over-fire: 72% of reports had two or more "yes") |
| Gate order and the single answer disagree | 30% of reports |
| "None of these" gate said yes | 19 of 50 (worded too broadly) |
| Brier score of the single answer (0 best, 2 worst) | 0.296 |
| Accepting its answer when confidence ≥ 0.6 (**the threshold**) | covers 72%, agrees 94% |
| Accepting its answer when confidence ≥ 0.9 (for comparison, not used) | covers 58%, agrees 92% |
| Cost of all 50 | $0.0046 (110,197 input tokens; output is not billed) |

**One threshold:** `SYS1_CONFIDENT_P` = 0.6 (`_shared/system-one.ts`) is the only Jev threshold, in
code and here. At 0.6 Jev answered 72% of the sample and agreed on 94% of those; 0.9 agreed no more
(92%) and answered less (58%), so nothing in the code or the sample argues for 0.9. It marks the
"confident" slice the Judge page shows. It decides nothing: Jev stays display only until the
promotion conditions in [ADR 0138](../adr/0138-promoting-the-system-one-decision-model.md) hold.

Measured on one-line summaries against model consensus, so this is reliability against other models,
not accuracy against people. It is why Jev runs in shadow mode first (ADR 0133): its answers are kept
beside stage 2's and scored against person corrections before anything acts on them.

**Same input as stage 2 (2026-12-09).** In production Jev now reads what stage 2's breakdown reads:
stage 1's extract (symptom, action, expected, actual) and the reporter's "what happened?" choice,
never the raw description (ADR 0133, addendum). Before, it read up to 6,000 characters of the
description, so a disagreement between the two could have been the input, not the model.

## Limits

- Agreement between models shows the taxonomy is *reliable*, not that it matches what a person
  would say (*validity*). Models can share a bias. The answer is to watch, over time, how often
  people correct a stored breakdown (the judge's EBT agreement), and the owner's rulings on items
  with no majority.
- Summaries only. Reading the full report changes some labels, mostly toward `mis`: a summary
  hides "the status said running" details. Stage 2 therefore classifies from stage 1's structured
  extract (what the person did, expected and saw) plus their optional "what happened?" choice.
  It never reads the raw report text: stage 2's output feeds coding agents, so it stays behind the
  air gap that keeps report text out of fix prompts.
- Three codes (`ack`, `con`, `dup`) and `hab` had no items in this sample. See "Kinds not yet
  measured" below.
- **Summaries may hide `mis` (measured 2026-12-09).** Stage 2 and now Jev classify from the extract, which is a
  summary of a kind. Whether it hides `mis` the way one-line summaries did is not yet measured. The
  plan: run the owner's private sample through the raters twice, `--input extract` and
  `--input raw` (`tools/ebt-judge/run.mjs`), and compare the `mis` share and agreement with the
  consensus. If raw text finds clearly more `mis`, the extract gains a field for what the screen
  said (a status word, a number), not raw text: the air gap stays. *Measured 2026-12-09: it does
  not; see "2026-12-09: air gap and the four unmeasured kinds" below.*

## Kinds not yet measured

`ack`, `con`, `dup` and `hab` had no items in the 50-report sample, so their κ is unknown.
[`tools/ebt-judge/samples/synthetic-ack-con-dup-hab.json`](../../tools/ebt-judge/samples/synthetic-ack-con-dup-hab.json)
holds 20 synthetic items (5 of each), written from the prototypes and border cases in
[breakdowns.md](breakdowns.md), with no report text, each with an `extract` for `--input extract`
and the intended code. Agreement on prototype items overstates real-world reliability: they test
that raters apply the definitions the same way, not that real reports of these kinds are easy.
Until a real sample has items of these kinds (from Signals: rage clicks are `ack`, and person
corrections), treat their codes as less settled than the rest. *The raters ran on this set on
2026-12-09; see the next section.*

## 2026-12-09: air gap and the four unmeasured kinds

Same four raters as the first study (`anthropic/claude-sonnet-5.5`, `openai/gpt-6.2-sol`,
`x-ai/grok-4.7`, `google/gemini-4-hydrogen`) through OpenRouter, same rubric, same tool
(`tools/ebt-judge/`, `--input`). 25 completed calls (one more was cut off and re-run), about $1.3 at list prices.

### Does the air gap cost accuracy? (P1-7)

- **Items:** 50 real reports, the most recent of the 56 that were written by a person (39 by end
  users, 11 by operators), not dismissed and with a stage 1 extract, from 8 apps,
  2026-10-15 to 2026-12-09. The text stays private.
- **Inputs:** the same items twice, one run each: stage 1's extract (symptom, action, expected,
  actual), as Jev reads it, and the report's own text. Stage 2 also reads stage 1's evidence
  summary, the environment and Sentry context; those were left out, so this tests the four text
  fields only. None of the 50 had a "what happened?" choice, so that part of the extract was not
  tested either. The raw text was short (median 594 characters against 444 for the extract).
- **Rule, written before any result:** the extract loses signal if 4 or more items move to a
  `mis` consensus under raw text, or the `mis` share of votes is 8 points higher, or agreement
  (Fleiss κ, or each model against the other three) is more than 0.10 lower on the extract.

| Measure | Extract | Raw text |
|---|---|---|
| Fleiss κ, codes / families | 0.80 / 0.84 | 0.67 / 0.68 |
| Items with no majority | 6 | 8 |
| `mis` share of all 200 votes | 15% | 17% |
| `mis` consensus | 6 items | 7 items |
| Each model against the other three (κ, codes) | 0.73 to 0.90, mean 0.86 | 0.62 to 0.85, mean 0.77 |

Each model against its own labels on the other input: κ 0.63 to 0.74. The two consensuses agree
on 30 of the 38 items with a majority in both (κ 0.76). Of the 8 that change, 6 go from `dead` on
the extract to `exp` on the raw text (the `dead` ↔ `exp` split R5 covers), 1 from `wait` to
`mis` and 1 from `wait` to `none`.

**Conclusion:** no rule was met, so on this sample the extract does not hide `mis`. Net 1 item
moved to `mis`, and raters agree more on the extract than on the raw text. No extract field for
"what the screen said" is needed now. The one consistent shift is `dead` → `exp` on 6 items:
the report's own words read as "not what I expected" where the extract reads as a dead end.
Higher agreement on the extract does not make it more accurate: every rater reads the framing
stage 1 already chose, and these 6 items are where that framing decides the label. Which of the
two is right needs a person's ruling, not more models. On raw text the family κ (0.68) is just
under the 0.7 bar.

**Ruling (2026-12-09, on the owner's delegation): `dead`.** All 6 are one shape: a page throws a
ReferenceError while it loads, so the person never sees it. The decision order asks Q6 ("after a
failure, was there no next step at all?") before Q12 (`exp`), and `exp` is the code for what no
more specific one fits. Reaching that page's goal has no other way (R1), so it is `dead`, and the
extract's reading stands. The raw text says "not what I expected" because a stack trace is all the
person had to describe it with.

### The four kinds never measured (P2-10)

20 synthetic items (5 each of `ack`, `con`, `dup`, `hab`), two runs per model, the second
shuffled; scored against the code each item was written for.

| Measure | Summary | Extract |
|---|---|---|
| Fleiss κ, codes / families | 0.94 / 0.92 | 0.89 / 0.95 |
| Items with no majority | 0 | 2 |
| Consensus matches the intended code | 18 of 20 | 17 of 20 |
| All 160 labels match, `ack` / `con` / `dup` / `hab` (of 40 each) | 40 / 33 / 40 / 34 | 40 / 33 / 35 / 33 |
| Run-to-run κ per model | 0.94 to 1.00 | 0.87 to 0.94 |

Where misses land: `con` → `exp` (6 and 7 labels), `hab` → `lang` (6 and 4), and on the extract
`dup` → `exp` (4) and `hab` → `exp` (3). All bars (κ ≥ 0.6 codes, ≥ 0.7 families, run-to-run ≥
0.8) pass on both inputs.

**Conclusion:** raters apply the four definitions the same way, and `ack` is the clearest.
These are prototypes written from the definitions, so they overstate real-world reliability; the
borders with `exp` (for `con`, `dup`, `hab`) and with `lang` (for `hab`) are where real reports
will split. Treat the four codes as settled in wording and unmeasured on real reports.

## 2026-12-09 (night): first reads against the consensus (review r2 P1-B)

Same 50 real reports; truth is the four-model consensus on the report text (42 have a majority).
Stage 1's first read was replayed with its real prompt on gpt-6-luna, the model production Stage 1
ran on for 505 of 519 reports in 30 days.

| First read | κ codes | κ families |
|---|---|---|
| Live path, from the report text (two runs) | 0.69 / 0.72 | 0.66 / 0.67 |
| Backfill path, from the stored extract | 0.52 | 0.47 |
| Codes stored in the database at the time (11 items) | 0.39 | 0.39 |

Run-to-run on the live path: 0.86. `llm_invocations` shows the backfill wrote 206 of the 211 stored
first reads, so the decision used its 0.52 (the plan named the live path first; the switch came after
the numbers and is recorded with them). "Numbers don't agree" was never wrong when a first read named
it (5/5, 6/6, 3/3; lower 95% bounds 0.57 / 0.61 / 0.44); its recall was 0.71 to 0.86. `dup` did not
occur in the sample. **Below the 0.6 bar, so Fix first does not rank by a first read** (ADR 0139),
and Stage 2 checks every first read of `mis`, `reg` or `dup` whatever Stage 1's confidence. Stage 2
did run 160 times on 159 reports in 30 days; only 7 carry its breakdown because most of those runs
came before breakdowns were stored.

## 2026-12-09 (night): the grader against the diagnosis (review r2 P0-B)

The Judge page read 0 of 15 agreed over 14 days. Since 2026-11-07 this project's grader was served by
gpt-6.1-terra through the model route (agreement over 60 days, all projects: Sonnet 5.5 77%,
gpt-6.1-terra 8%); the eval record had only measured Sonnet. 13 of the 15 disagreements were about
repro steps a Sentry event cannot have. Read by a person (the lead), the diagnosis was right on at
least 4 of 5 checked and the grader wrong. The grading rules now sit in the user prompt
(agreement = category, severity and area only; "Unknown" is an answer; monitoring events have no
reporter). Offline re-grade of the 15: old prompt terra 7–8/15, Sonnet 13–14/15; new prompt 15/15 on
both, twice. Judge golden set: terra 0.43 → 1.0; Sonnet 1.0 → 1.0 (23 cases).

## 2026-12-11: which agreement opens a first read's full words (review r7 S4)

First reads show only their family (Time, Reality, Failure, Words, Body and habit, Others) until the
newest measurement on the gate path in `_shared/first-read-agreement.json` (copied to the console's
`firstReadAgreement.json`, kept identical by a test) has 30 or more person-written reports and a
family κ of 0.6 or more. The gate path is `stored`: the codes the console actually shows, written by
the production path. Fewer than 30 reports counts as not measured (lead, on the owner's delegation).

| Path | n | κ | Role |
|---|---|---|---|
| `stored` (after the 12-10 redo) | 8 | codes 0.20 (2 of 8); family not measured | the gate: not measured, family only |
| `stored_before_redo` | 11 | 0.39 | history |
| `extract_backfill` | 50 | 0.47 | information |
| `body_replay` | 50 | 0.66 / 0.67 | information |

Findings of Mushi Mushi's own checks never use this gate: they read "Would show as: …".

## Re-running

```bash
# the four raters, two runs each
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> \
  --samples samples/<file>.json --out <private dir>/labels --models <a>,<b>,<c>,<d> --runs 2
# candidate stage 2 models, scored against the raters' consensus without voting
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> \
  --samples samples/<file>.json --out <private dir>/labels-cand --models <candidate> --runs 2
node tools/ebt-judge/score.mjs --labels <private dir>/labels --compare <private dir>/labels-cand
```

`score.mjs` replaces the original kit's Python scorer and gives the same Fleiss κ, Cohen κ and
family numbers.

Keep sample files outside the repository. `tools/ebt-judge/samples/example.json` is synthetic and
only shows the format.
