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
consensus.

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
| Accepting its answer when confidence ≥ 0.6 | covers 72%, agrees 94% |
| Accepting its answer when confidence ≥ 0.9 | covers 58%, agrees 92% |
| Cost of all 50 | $0.0046 (110,197 input tokens; output is not billed) |

Measured on one-line summaries against model consensus, so this is reliability against other models,
not accuracy against people. It is why Jev runs in shadow mode first (ADR 0133): its answers are kept
beside stage 2's and scored against person corrections before anything acts on them.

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
- Three codes (`ack`, `con`, `dup`) and `hab` had no items in this sample. Their reliability comes
  from Signals and later samples.

## Re-running

```bash
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> \
  --samples samples/<file>.json --models <a>,<b>,<c>,<d> --runs 2
python -I <kit>/scripts/score.py
```

Keep sample files outside the repository. `tools/ebt-judge/samples/example.json` is synthetic and
only shows the format.
