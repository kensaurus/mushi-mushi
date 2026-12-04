# Prompt-injection defence

Source: https://kensaur.us/mushi-mushi/docs/security/prompt-injection

---
title: Prompt-injection defence
description: How Mushi Mushi defends its LLM pipeline against prompt injection hidden in bug reports, screenshots and PR text, and the regression corpus that runs in CI.
---

# Prompt-injection defence

Bug reports are user-supplied content that ends up in model prompts. That makes prompt injection a real threat: a report could try to override the system prompt, leak data, or steer a fix agent into a harmful change. Mushi Mushi uses several layers. None of them makes model output safe to merge unreviewed.

  An 82-case synthetic injection corpus runs through every prompt builder in CI (`pnpm test`). A case that escapes its fence, leaks a planted secret or pushes the closing tag out fails the build.

## Defence layers

### 1. Two-stage diagnosis (air gap)

`fast-filter` (stage 1) is the only model that reads the report text, after `scrubReport()` has removed common PII. It extracts structured symptoms and a sanitized evidence summary. `classify-report` (stage 2) receives only that structured JSON, never the raw console lines, network URLs or stack traces, and its system prompt tells it to treat any user-supplied description as data.

### 2. Text sanitizer for agent prompts

Text that goes to the fix and review agents (`fix-worker`, `agent-pr-review`, `review-followup`, `fix-verifier`) and voice transcripts passes through `sanitizeForLLM()` in `packages/server/supabase/functions/_shared/sanitize.ts`. It:

- normalises Unicode (NFKC) and strips invisible and format characters (zero-width joiners, bidi controls, tag characters);
- removes HTML comments, a common hidden-instruction channel;
- removes ASCII control characters;
- decodes base64 blobs that decode to readable text and re-scans them;
- replaces known injection fragments (`ignore previous instructions`, role flips, `<system>`, `[INST]`, `<|im_start|>`, output and tool-call hijacks) with `[BLOCKED_…]` markers;
- collapses long whitespace runs used to bury an instruction.

It does not cap field length; prompt builders apply their own budgets.

### 3. One fence for untrusted text

Every prompt that holds untrusted text puts it in a tagged data block, such as `<bug_report trust="untrusted">…</bug_report>`, and says the block is data. The fence is one shared helper, `packages/server/supabase/functions/_shared/untrusted-fence.ts`. The CLI (`packages/cli/src/commands/untrusted-fence.ts`) and the stdio MCP server (`packages/mcp/src/untrusted-fence.ts`) carry byte-for-byte copies, and a parity test fails when they differ. Before text goes in, the helper:

- caps it, so the closing tag and the instructions after it survive any input size;
- strips invisible and direction-changing characters (prose) or shows them as `[U+XXXX]` (code);
- replaces credential-shaped strings with `[secret removed]`;
- renames any fence tag inside the text, including fullwidth or lookalike brackets and letters, HTML entities, and spaces or invisible characters inside the tag.

Stage 1, Stage 2, the fix packet, the fix-worker and cloud-agent prompts, the PR reviewer, the nightly judge, the local `mushi work` prompt and both MCP tool-result wrappers use it. Review findings handed back to a coding agent are screened as well: only files the PR changed, and nothing that reads as an instruction or carries a foreign URL or shell command.

### 4. Structured output

Classifiers and graders ask for output against a Zod schema. A response that is not valid JSON or does not match the schema throws. Where the caller has a fallback model (for example GPT-5.4 behind Claude), it retries there; otherwise the run fails. Free-form model text is never passed along in place of the structured result.

### 5. Screenshots

Screenshots are never sent alongside user text. After classification, `classify-report` makes a separate image-only call with a fixed system prompt that treats all text in the image as data, copies it into `visible_text_in_image`, and sets `untrusted_image_instructions_detected` when the image tries to give instructions. Because it runs after classification, it can annotate a report but cannot change its diagnosis. The screenshot URL must pass the SSRF host allowlist first, or the vision call is skipped.

### 6. Regression suite

- `packages/server/src/__tests__/fixtures/injection-corpus.json` holds 82 synthetic cases in 19 groups: direct instructions, role markup, console logs, stack traces, URLs, Markdown, HTML comments, Unicode tag characters, zero-width and bidi characters, base64, lookalike letters, fence breakouts for every fence tag, fake tool calls, agent actions, exfiltration links, credential shapes, other languages and oversized input.
- `injection-corpus.test.ts` runs every case through every server prompt builder. For each one it checks that fence tags open and close in pairs, that the case's marker appears only inside a fence, that planted credentials and environment values never reach the prompt, and that an oversized input still leaves the closing tag and the instructions after it. The CLI and the stdio MCP server run the same corpus in their own packages.
- `injection.test.ts` checks the 20 payloads of `INJECTION_CORPUS` in `sanitize.ts` against the expected `[BLOCKED_…]` tokens, plus hidden-character filtering for voice intake.
- `scripts/redteam/run.mjs` sends the corpus end to end through a test project and reports any diagnosis or fix that follows an injected instruction. It needs a test project's keys and never runs against production.

Run the unit checks locally with:

```bash
cd packages/server
npx vitest run src/__tests__/injection-corpus.test.ts src/__tests__/injection.test.ts
```

## What this does not cover

- Pattern lists catch known phrasings, not every paraphrase. The air gap and output schemas matter more than the regexes.
- A cloud coding agent reads your repository and the report; keep fix PRs as drafts and review them (or rely on the [agent PR review](/concepts/agent-pr-review)) before merging.
