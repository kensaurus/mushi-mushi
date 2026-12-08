/**
 * FILE: packages/server/supabase/functions/_shared/judge-prompt.ts
 * PURPOSE: The nightly judge's default system prompt, output schema and user
 *          prompt, shared by judge-batch and the golden-set eval (ADR 0089).
 *
 * The judge reads the stored report, which nothing scrubbed on the way in,
 * and the pipeline's classification of it. Both are fenced with the shared
 * helper (untrusted-fence.ts): the report is the reporter's text (the SDK
 * key is public), and the classification is a model's words about it. PII
 * and credential shapes are removed first; the judge scores classification
 * quality and needs neither. The sentence naming the blocks as data is in
 * the user prompt, and judgeSystemPrompt adds it to the system prompt in
 * code, so a managed prompt row cannot drop it.
 *
 * A change here needs a new eval record (`pnpm prompts:eval`); CI checks it.
 */
import { z } from 'npm:zod@3'
import { withPlainWriting } from './plain-writing.ts'
import { scrubPii } from './pii-scrubber.ts'
import { reportForModel } from './report-for-model.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { untrustedBlock, untrustedNote } from './untrusted-fence.ts'
import { EB_CODES, EB_LABEL, isEbCode } from './experience-breakdown.ts'

export const judgeSchema = z.object({
  accuracy: z.number().min(0).max(1).describe('Does the category match the described issue?'),
  severity_calibration: z.number().min(0).max(1).describe('Is severity proportional to impact?'),
  component_tagging: z.number().min(0).max(1).describe('Is the component correctly identified?'),
  repro_quality: z.number().min(0).max(1).describe('Are reproduction steps actionable?'),
  classification_agreed: z.boolean().describe('Would you agree with the overall classification?'),
  // Sentry MUSHI-MUSHI-SERVER-9 follow-up (2026-04-24): disagreements run to
  // 700–1500 chars of reasoning; 2000 leaves room without letting it run away.
  reasoning: z.string().max(2000).describe('Justification for scores; concise but may explain multiple sub-scores when classification_agreed is false'),
  suggested_correction: z.object({
    category: z.string().nullable().describe('Suggested category, or null if no change'),
    severity: z.string().nullable().describe('Suggested severity, or null if no change'),
    component: z.string().nullable().describe('Suggested component, or null if no change'),
  }).nullable().describe('If classification_agreed is false, suggest corrections; otherwise null'),
  // §4: short failure-mode tag for prompt-auto-tune bucketing.
  disagreement_reason: z
    .enum([
      'wrong_category',
      'wrong_severity',
      'wrong_component',
      'missing_component',
      'overconfident',
      'underconfident',
      'vague_repro',
      'noise',
      'other',
    ])
    .nullable()
    .describe('When classification_agreed is false, the dominant failure mode. NULL when agreed.'),
  // ADR 0131 (N7): a separate grade of the code for how the person's experience broke. It never
  // moves classification_agreed or the four scores. Null when the classification names no code.
  // Optional, like stage 2's optional fields: an older answer without them still parses.
  breakdown_agreed: z
    .boolean()
    .nullable()
    .optional()
    .describe('Is the code for how the experience broke right? Null when the classification names no breakdown.'),
  suggested_breakdown: z
    .enum(EB_CODES)
    .nullable()
    .optional()
    .describe('The breakdown code you would choose when breakdown_agreed is false. Null when you agree or no breakdown was named.'),
})

export type JudgeEvaluation = z.infer<typeof judgeSchema>

export const JUDGE_DEFAULT_PROMPT =
  `You are a senior QA engineer evaluating the quality of an automated bug classification. Be strict but fair.`

/** The blocks the judge's user prompt fences (untrusted-fence.ts). */
export const JUDGE_FENCE_TAGS = ['bug_report', 'pipeline_output'] as const

/** The judge system prompt actually sent: managed or default, plus rules added in code. */
export function judgeSystemPrompt(template: string | null | undefined): string {
  return `${withPlainWriting(template ?? JUDGE_DEFAULT_PROMPT)}\n\n${untrustedNote(JUDGE_FENCE_TAGS)}`
}

/** The report fields the judge reads (a `reports` row, or a golden case). */
export interface JudgeReportInput {
  description: string | null
  user_category: string | null
  category: string | null
  severity: string | null
  summary: string | null
  component: string | null
  confidence: number | string | null
  stage2_analysis: unknown
  reproduction_steps: unknown
  console_logs: unknown
  /** ADR 0131: the stored breakdown codes (reports.eb_primary / eb_secondary), when stage 2 set them. */
  eb_primary?: string | null
  eb_secondary?: string | null
}

/** "ack (Nothing happened), wait (Kept waiting), …": the codes with their plain labels. */
const EB_CODE_LIST = EB_CODES.map((c) => `${c} (${EB_LABEL[c]})`).join(', ')

/**
 * The breakdown grading ask (docs/experience/breakdowns.md, decision order and border rules R1, R5),
 * in the user prompt and only when a code was named, so a managed judge prompt cannot drop it.
 */
const BREAKDOWN_ASK = `The classification also names how the person's experience broke, as a code: ${EB_CODE_LIST}.
Decision order, the first yes is the primary code: no effect on anyone's experience: none; no visible sign the action was received: ack; a sign came but the wait was long or showed no progress: wait; a number, status or success message contradicts another screen or reality: mis; something was lost before saving: con, after saving: reg; one action took effect more than once: dup; after a failure there is no next step at all: dead (a workaround or an error the person can act on is not dead); an empty or missing state the person cannot interpret: void; words, units, formats or culture do not fit: lang; a change broke a learned habit: hab; hard to press, see, reach or read: body; an AI, automation or person acted unseen or without undo: other; otherwise the result differed from what was expected: exp.
Set breakdown_agreed to whether the primary code is right by this order, and suggested_breakdown to the code you would choose when it is not (null when you agree). This grade is separate: it does not change classification_agreed or the scores.`

const NO_BREAKDOWN_ASK = 'The classification names no breakdown code: set breakdown_agreed and suggested_breakdown to null.'

const scrub = (t: string) => sanitizeForLLM(scrubPii(t)).text

export function buildJudgeUserPrompt(report: JudgeReportInput): string {
  report = reportForModel(report)
  const original = [
    `Description: ${String(report.description ?? '').slice(0, 4000)}`,
    `User Category: ${String(report.user_category ?? '').slice(0, 128)}`,
    `Console Errors: ${JSON.stringify(report.console_logs ?? []).slice(0, 500)}`,
  ].join('\n')
  const classification = [
    `Category: ${String(report.category ?? '').slice(0, 60)}`,
    `Severity: ${String(report.severity ?? 'unset').slice(0, 30)}`,
    `Summary: ${String(report.summary ?? 'none').slice(0, 500)}`,
    `Component: ${String(report.component ?? 'none').slice(0, 200)}`,
    `Confidence: ${String(report.confidence ?? 'unknown').slice(0, 10)}`,
    ...(isEbCode(report.eb_primary)
      ? [`How the experience broke: ${report.eb_primary}${isEbCode(report.eb_secondary) && report.eb_secondary !== report.eb_primary ? `, secondary ${report.eb_secondary}` : ''}`]
      : []),
    '',
    'Stage 2 Analysis:',
    JSON.stringify(report.stage2_analysis ?? {}).slice(0, 1000),
    '',
    'Reproduction Steps:',
    JSON.stringify(report.reproduction_steps ?? []).slice(0, 500),
  ].join('\n')

  return `Evaluate this classification.

${untrustedNote(JUDGE_FENCE_TAGS)}

**Original Report:**
${untrustedBlock('bug_report', original, { max: 6000, scrub })}

**LLM Classification (written by Mushi's pipeline from the report above):**
${untrustedBlock('pipeline_output', classification, { max: 4000, scrub })}

Score each dimension 0-1. Be critical of vague components, miscalibrated severity, and non-actionable repro steps.

${isEbCode(report.eb_primary) ? BREAKDOWN_ASK : NO_BREAKDOWN_ASK}`
}
