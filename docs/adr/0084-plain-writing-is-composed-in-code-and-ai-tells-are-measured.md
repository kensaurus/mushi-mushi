# 0084. Plain writing is composed in code, and AI tells are measured, never enforced

Status: Accepted 2026-12-02 (owner approved the Mushi research plan, "All of
it", items Q6, Q8, Q9 and B6; recorded by the implementing agent). Date: 2026-12-02

Related: ADR [0039](0039-better-models-make-mushi-better.md) (code for facts,
models for judgement, outcomes per model), ADR
[0067](0067-ux-scorecard-scores-pages-on-a-written-rubric.md) and
[0072](0072-iteration-timeline-pinned-baselines-and-score-cache.md) (the
scorecard rubric and its verdict cache), `_shared/plain-writing.ts`,
`_shared/prose-tells.ts`, `_shared/prose-guard.ts`,
`_shared/prose-lexicon.json`, `docs/marketing/VOICE.md`.

## Context

Model output that people read (diagnoses, review summaries, the weekly digest,
lessons, chat answers, agent PR text) carried the usual AI tells: "not just X,
but Y", closing lines that repeat the point, "crucial", "robust",
"comprehensive", chat wrappers. Only hand-written copy was checked, by two CI
scripts whose word lists had drifted apart (the console missed "unlock",
"elevate", "disrupt"). Style rules written into a prompt constant did not
hold either: a managed prompt row (`prompt_versions`) or `prompt-auto-tune`
replaces the constant, so the rule disappears with it.

## Decision

1. **One writing block, composed in code.** `_shared/plain-writing.ts`
   (byte-identical in `packages/cli/src/lib/plain-writing.ts`) holds a short
   "write plainly" block, reworded from blader/humanizer (MIT, `a32f244`).
   Every prompt whose output people read gets it through `withPlainWriting`
   (or `PLAIN_WRITING_RULES`) on the prompt actually sent, after any managed
   row was chosen, the way fix-worker appends `FIX_OUTPUT_CONTRACT`. The block
   covers prose only and never changes code, quoted evidence, JSON or a
   required format. A composed prompt is never written back to
   `prompt_versions`. A new prose-writing LLM stage composes it too;
   `packages/server/src/__tests__/plain-writing.test.ts` lists the sites.
2. **AI tells are measured, not enforced.** `_shared/prose-tells.ts` counts
   tells in model output (prose only: code, quotes and blockquotes are left
   out) and strips a chat wrapper at the start or end. One word never counts
   as a problem: a text is "clustered" only when several different tells pile
   up for its length. `_shared/prose-guard.ts` logs `prose_tells` per surface,
   model, prompt version and lexicon version (plus a Langfuse score when there
   is a trace). It asks for at most one rewrite, only when the tells cluster
   and the caller passes a cheap call, and keeps the rewrite only when code
   accepts it (fewer tells, every number, code span and path kept). It never
   throws and never fails or delays a fix, a review or a lesson past that one
   call.
3. **One lexicon.** `_shared/prose-lexicon.json` is the single word list.
   `check-public-voice` and `check-console-voice` read its `marketing` list as
   CI bans on hand-written copy; the runtime counter reads every list. The
   overused-AI-word and staging lists stay runtime-only, since banning
   "crucial" or "robust" in hand-written copy would fail ordinary lines. An
   entry may opt out of the console ban, or be checked there only in text of
   two or more words, with a written reason: `unlock` (14 console strings use
   it literally: what a plan includes, a Locked or Unlocked state) and
   `elevate` (`elevated` is also a variant name).
4. **Users' apps too.** The Screens rubric's `copy` dimension flags generic,
   padded or AI-sounding text in the scored app, only as a repeated pattern
   quoted from the page (`ux-scorecard-2026-12-02.2`). The skills and rules
   Mushi ships to users' agents carry a short writing section.

## Rejected

- **A hard fail on a slop word.** It would stall real fixes over one word, and
  weak tells only mean something together.
- **Style rules in the prompt constants only.** Managed and auto-tuned prompt
  rows replace them.
- **A new `llm_invocations` column for the count.** Code would write it before
  the migration is live, every cost row would fail, and the spend ledger
  would break. The log line and the Langfuse score carry the metric.
- **Vale or another linter on the edge.** A Go binary; it fits host CI only.

## Consequences

- When models write more plainly, the counter shows it per model and per
  prompt version, and the rewrite stops being asked for (ADR 0039).
- Adding a banned marketing word is a one-line JSON change that both CI checks
  and the runtime counter pick up.
- The fix prompts compose the same block (2026-12-02, e6e1e90fd, order fixed
  on wip/b10-pipe2): fix-worker, the cloud adapters, a handed-off fix packet
  and `mushi work`. In each the block goes right before the output format
  (fix-worker's `FIX_OUTPUT_CONTRACT`; the fix-agent contract's evidence
  footer and verdict line), which stays the last instruction, and a length
  cut reaches neither. The fix rationale goes through `guardProse`
  (`fix_rationale`, measure only) before it becomes the PR and commit text.
