/**
 * FILE: ai-disclosure.ts
 * PURPOSE: Mark what Mushi's AI agents write as AI-generated, so a person
 *          reading a pull request or the git history can always tell:
 *          the `ai-generated` label and a first line in every PR Mushi
 *          opens or takes over, and an `AI-generated:` trailer on every
 *          commit Mushi writes for an agent. This is the transparency duty
 *          of Article 50 of the EU AI Act.
 *
 * Dependency-free on purpose. It is copied byte for byte to
 * packages/cli/src/commands/ai-disclosure.ts; the parity test
 * (packages/server/src/__tests__/untrusted-fence-parity.test.ts) fails when
 * the copies differ.
 */

/** The GitHub label on every PR an AI agent wrote for Mushi. GitHub creates it on first use. */
export const AI_GENERATED_LABEL = 'ai-generated'

/** What every disclosure line starts with; a body that already has it is left alone. */
const LINE_MARK = '**AI-generated.**'

/** The first line of a PR whose code an AI agent wrote. */
export const AI_GENERATED_LINE = `> ${LINE_MARK} An AI coding agent wrote this change for Mushi Mushi. Review it as you would any change before you merge it.`

/** The first line of a PR Mushi opened on its own without a person (a revert, a merge train). */
export const AI_AUTOMATION_LINE = `> ${LINE_MARK} Mushi Mushi opened this pull request on its own, and AI coding agents wrote the changes it carries. Review it as you would any change before you merge it.`

/** `body` with the disclosure line first, once. */
export function withAiGeneratedLine(body: string | null | undefined, line: string = AI_GENERATED_LINE): string {
  const b = body ?? ''
  if (b.includes(LINE_MARK)) return b
  return b.trim() ? `${line}\n\n${b}` : line
}

/** `labels` with the `ai-generated` label, once. */
export function withAiGeneratedLabel(labels: readonly string[] = []): string[] {
  return labels.includes(AI_GENERATED_LABEL) ? [...labels] : [...labels, AI_GENERATED_LABEL]
}

/** The commit trailer, naming the agent or model when known: `AI-generated: Mushi Mushi (claude)`. */
export function aiGeneratedTrailer(agent?: string | null): string {
  const name = (agent ?? '').replace(/[^\w .:/@+-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return `AI-generated: Mushi Mushi${name ? ` (${name})` : ''}`
}

/** A commit message with the AI-generated trailer, joined to an existing trailer block, once. */
export function withAiGeneratedTrailer(message: string, agent?: string | null): string {
  if (/^AI-generated:/m.test(message)) return message
  const trimmed = message.replace(/\s+$/, '')
  const paragraphs = trimmed.split(/\n[ \t]*\n/)
  const last = paragraphs[paragraphs.length - 1] ?? ''
  // A trailer block is the last paragraph after the subject, every line `Key: value`.
  const trailerBlock = paragraphs.length > 1 && last.split('\n').every((l) => /^[A-Za-z][\w-]*: \S/.test(l))
  return `${trimmed}${trailerBlock ? '\n' : '\n\n'}${aiGeneratedTrailer(agent)}`
}
