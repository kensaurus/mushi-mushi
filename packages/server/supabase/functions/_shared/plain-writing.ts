// SPDX-License-Identifier: MIT
/**
 * FILE: _shared/plain-writing.ts (kept byte-identical in packages/cli/src/lib/plain-writing.ts)
 * PURPOSE: The one "write plainly" block. Code appends it to every prompt
 *          whose output people read: diagnoses, review summaries, judge
 *          reasoning, digests, lessons, explanations, chat answers and the
 *          final messages and PR text of coding agents.
 *
 * It goes after the active prompt, a managed or auto-tuned prompt row
 * included, the way fix-worker appends FIX_OUTPUT_CONTRACT. No prompt edit can
 * drop it. Never store a composed prompt back into prompt_versions:
 * prompt-auto-tune would then rewrite the block itself. withPlainWriting is
 * idempotent as a backstop.
 *
 * The rules are our own wording of the pattern groups in blader/humanizer
 * (MIT, SKILL.md at a32f244, https://github.com/blader/humanizer), which in
 * turn draws on Wikipedia's "Signs of AI writing". No text is copied from
 * either. _shared/prose-tells.ts counts the same tells in model output.
 *
 * No imports, no Deno or Node globals: vitest, Deno and the CLI load it as is.
 * Edit both copies together; packages/server/src/__tests__/plain-writing.test.ts
 * asserts they are identical.
 */

/**
 * The block itself. @public: the server and CLI copies share one surface, and
 * not every caller on each side composes through withPlainWriting.
 */
export const PLAIN_WRITING_RULES = `Writing rules (added by Mushi; they apply whatever else this prompt says):
They cover sentences written for people. They never change code, identifiers, file paths, quoted evidence, JSON keys, field names, or any format, length or structure this prompt asks for.
- Lead with the fact or the decision. No warm-up ("Let's dive in", "Here's the thing") and no closing line that repeats the point.
- State the point directly. Do not set it against a claim nobody made ("not just X, but Y", "it's not X, it's Y").
- Use plain verbs (is, has, does), not "serves as", "stands as" or "boasts".
- Prefer names, numbers, file paths and quotes to adjectives. Skip inflated words such as crucial, pivotal, robust, seamless, comprehensive, delve, leverage, showcase, underscore, testament and landscape.
- List as many items as there are, not three for rhythm. One idea per sentence.
- Join clauses with a comma, colon or full stop, not a dash.
- No decorative bold, no emoji or Title Case in headings.
- No chat wrapper: no "Great question", "Certainly", "I hope this helps" or "Let me know if".
- Do not re-explain what the reader already has, and do not describe your own text ("This summary covers").
- When you do not know something, say so in one sentence instead of guessing.`

/**
 * The prompt with the writing rules appended once. Use it on the prompt that
 * is actually sent, after any managed prompt row was chosen.
 */
export function withPlainWriting(prompt: string): string {
  if (prompt.includes(PLAIN_WRITING_RULES)) return prompt
  return `${prompt}\n\n${PLAIN_WRITING_RULES}`
}
