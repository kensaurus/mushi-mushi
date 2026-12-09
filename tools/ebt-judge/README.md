# ebt-judge: does everyone classify a breakdown the same way?

Runs several models as independent raters over the same bug reports, using the Experience
Breakdown Taxonomy ([docs/experience/breakdowns.md](../../docs/experience/breakdowns.md)), and
measures how much they agree. Results from the first run are in
[docs/experience/validation.md](../../docs/experience/validation.md).

No dependencies (Node 20+). One OpenRouter key reaches every vendor.

```bash
# 1. See the prompt size, call nothing
node tools/ebt-judge/run.mjs --models anthropic/claude-sonnet-5.5 --runs 1 --dry-run

# 2. Raters: one model per vendor, two runs each (run 2 shuffles the order)
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs \
  --kit <private dir> --samples samples/<file>.json --out labels \
  --models anthropic/claude-sonnet-5.5,openai/gpt-6.2-sol,x-ai/grok-4.7,google/gemini-4-hydrogen --runs 2

# 3. Optional: candidates scored against the raters' consensus without voting
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> --samples samples/<file>.json \
  --out labels-cand --models anthropic/claude-haiku-5.5 --runs 2

# 4. Score
node tools/ebt-judge/score.mjs --labels <private dir>/labels --compare <private dir>/labels-cand
```

`--kit` is a directory holding `rubric/ebt_rubric.md` and the samples; it defaults to this folder
(`samples/example.json` is synthetic and only shows the format). Label files land in `<kit>/<out>`,
holding only the validated labels (raw replies are printed, never saved). Existing label files are skipped, so a re-run only
fills gaps.

**What raters read** (`--input`, default `summary`). Stage 2 and the System One shadow classify
from Stage 1's extract, never the raw report (the air gap). To measure what that costs, give each
sample item an `extract` (`symptom`, `action`, `expected`, `actual`, optional `feeling` from the
widget's choices) and a `raw` text, then run the same raters twice:

```bash
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> --samples samples/<file>.json \
  --models <a>,<b>,<c>,<d> --runs 1 --input extract   # labels land in <kit>/labels-extract
OPENROUTER_API_KEY=... node tools/ebt-judge/run.mjs --kit <private dir> --samples samples/<file>.json \
  --models <a>,<b>,<c>,<d> --runs 1 --input raw       # labels land in <kit>/labels-raw
node tools/ebt-judge/score.mjs --labels <private dir>/labels-extract
node tools/ebt-judge/score.mjs --labels <private dir>/labels-raw
```

Compare the `mis` share and the agreement with the consensus between the two. Only the item's
`no`, `app` and the chosen input reach a rater; an item missing that input stops the run before
any call. `samples/synthetic-ack-con-dup-hab.json` (public, synthetic) has all three inputs and
covers the four kinds the first study had none of.

**Bars** (ADR 0131): Fleiss κ ≥ 0.6 on codes and ≥ 0.7 on families; each model's run-to-run κ
≥ 0.8; `none` ≤ 20% and `exp` ≤ 25% of the consensus. A model used for stage 2 needs run-to-run κ
≥ 0.8 and κ ≥ 0.6 against the consensus.

**Privacy.** Real report summaries describe private apps: keep them, the label files and the
results outside this repository. Only the numbers go into validation.md. The key is read from the
environment and never printed.

**Limits.** Agreement between models shows the taxonomy is reliable, not that it matches what a
person would say. Models can share a bias; pick raters from different vendors, and let the owner
rule on items with no majority.

Keep `rubric/ebt_rubric.md` in step with `docs/experience/breakdowns.md`.
