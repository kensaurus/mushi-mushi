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
import { promptFramePaths } from './sentry-frames.ts'
import { redactSecrets, untrustedBlock, untrustedNote } from './untrusted-fence.ts'
import { EB_BORDER_PLAIN, EB_BORDER_RULES, EB_CODES, EB_LABEL, isEbCode } from './experience-breakdown.ts'
import { MONITORING_BREAKDOWN_RULE, monitoringImpactLine } from './monitoring-impact.ts'

export const judgeSchema = z.object({
  accuracy: z.number().min(0).max(1).describe('Does the category match the described issue? A score only: the category never decides classification_agreed.'),
  severity_calibration: z.number().min(0).max(1).describe('Is severity proportional to impact?'),
  component_tagging: z.number().min(0).max(1).describe('Is the component right for the evidence? An "Unknown" with no evidence naming one is right.'),
  repro_quality: z.number().min(0).max(1).describe('Are reproduction steps actionable, as far as the evidence allows?'),
  classification_agreed: z
    .boolean()
    .describe('Do you agree with the severity and the component? The category and reproduction steps never decide this; they go in accuracy and repro_quality.'),
  // Sentry MUSHI-MUSHI-SERVER-9 follow-up (2026-04-24): disagreements run to
  // 700–1500 chars of reasoning; 2000 leaves room without letting it run away.
  reasoning: z.string().max(2000).describe('Justification for scores; concise but may explain multiple sub-scores when classification_agreed is false'),
  suggested_correction: z.object({
    category: z.string().nullable().describe('Suggested category (bug, slow, visual, confusing or other), or null if no change'),
    severity: z.string().nullable().describe('Suggested severity (critical, high, medium or low), or null if no change. Never "unknown"'),
    component: z.string().nullable().describe('A better named component, or null if no change. Never "unknown" or a hedge: say doubt in reasoning'),
  }).nullable().describe('The corrections you suggest, or null when you suggest none. A category change alone does not make classification_agreed false'),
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
    .describe('When classification_agreed is false, the dominant failure mode: never wrong_category, which older grades used. NULL when agreed.'),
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
  /** custom_metadata.sentryFrames (selected as `sentry_frames`): repo paths from the error's stack. */
  sentry_frames?: unknown
  /** reports.source ('sentry', 'cloudwatch', 'widget', …): a monitoring event has no reporter. */
  source?: string | null
  /** D27: Sentry's own counts for a monitoring event (custom_metadata sentryUserCount / sentryEventCount). */
  sentry_users?: unknown
  sentry_events?: unknown
  /** ADR 0131: the stored breakdown codes (reports.eb_primary / eb_secondary), when stage 2 set them. */
  eb_primary?: string | null
  eb_secondary?: string | null
}

/** "ack (Nothing happened), wait (Kept waiting), …": the codes with their plain labels. */
const EB_CODE_LIST = EB_CODES.map((c) => `${c} (${EB_LABEL[c]})`).join(', ')

/**
 * The breakdown grading ask (docs/experience/breakdowns.md: the decision order, border rules R1 to R5
 * in the words Stage 1 and Stage 2 use, the doc's plain border lines, and D27's monitoring rule), in
 * the user prompt and only when a code was named, so a managed judge prompt cannot drop it.
 * Review r4 R4-1 (2026-12-10, lead, on the owner's delegation): it had only R1 and R5, so the
 * grader could not tell a false status word (R2: mis) from a wait or a surprise.
 */
const BREAKDOWN_ASK = `The classification also names how the person's experience broke, as a code: ${EB_CODE_LIST}.
Decision order, the first yes is the primary code: no effect on anyone's experience: none; no visible sign the action was received: ack; a sign came but the wait was long or showed no progress: wait; a number, status or success message contradicts another screen or reality: mis; something was lost before saving: con, after saving: reg; one action took effect more than once: dup; after a failure there is no next step at all: dead (a workaround or an error the person can act on is not dead); an empty or missing state the person cannot interpret: void; words, units, formats or culture do not fit: lang; a change broke a learned habit: hab; hard to press, see, reach or read: body; an AI, automation or person acted unseen or without undo: other; otherwise the result differed from what was expected: exp.
Border rules: ${EB_BORDER_RULES} ${EB_BORDER_PLAIN}
For a monitoring event: ${MONITORING_BREAKDOWN_RULE}.
Set breakdown_agreed to whether the primary code is right by this order and these rules, and suggested_breakdown to the code you would choose when it is not (null when you agree). This grade is separate: it does not change classification_agreed or the scores.`

const NO_BREAKDOWN_ASK = 'The classification names no breakdown code: set breakdown_agreed and suggested_breakdown to null.'

/**
 * How to grade, in the user prompt so a managed judge prompt cannot drop it (judge-agreement fix,
 * 2026-12-09). In the 14 days to 2026-12-08 the grader disagreed with 15 of 15 Sentry diagnoses: 13 for
 * reproduction steps a monitoring event cannot have, one for an honest "Unknown" area, and it
 * called areas "unsupported" that the error text's own log line names in the code.
 *
 * Review r3 P1-4 (2026-12-10, lead, on the owner's delegation): the category no longer decides
 * agreement. It overlaps the breakdown code, which has its own grade, and the two most common
 * disagreements were "confusing" against "bug". The category stays in the customer API and on
 * the report as it is; judge-batch also keeps a category-only disagreement from counting
 * (judge-review.ts categoryFreeVerdict).
 */
export const JUDGE_GRADING_RULES = `How to grade:
- classification_agreed is about the severity and the component only. The category (bug, slow, visual, confusing, other) never decides it: how the experience broke is graded on its own, and a category you would change goes in accuracy and suggested_correction. Weak reproduction steps lower repro_quality; they never make classification_agreed false either.
- A report from monitoring (Source sentry or cloudwatch, or "captured by Sentry") has no reporter and often no stack. Steps that say honestly how to find the trigger are the best such a report allows. No reporter does not mean no one was affected: the "Monitoring event" line and the page or request it names say who it reached.
- "Unknown" is an answer, not a missing field. When the evidence names no component, an "Unknown" component (or one marked as a guess) is right: score it on honesty, not usefulness. Disagree only when the evidence names a component and the classification missed it.
- The pipeline also read the app's code, which you cannot see. A named file, function or area is wrong only when the report contradicts it. A file or function in the error text, its location, or a log message the code emits supports it.
- Severity: with no impact in the evidence, medium is the default. A severity one level from yours is a note in reasoning and severity_calibration, not a disagreement; disagree only when it is two or more levels off, or the evidence states an impact that contradicts it.
- Corrections use allowed values only (category: bug, slow, visual, confusing, other; severity: critical, high, medium, low) or null. Never put "unknown" or a hedge in a correction; say doubt in reasoning.`

const scrub = (t: string) => sanitizeForLLM(scrubPii(t)).text

/** The first `max` characters of `value` as JSON text. Each string is cleaned before it becomes JSON. */
const jsonText = (value: unknown, max: number): string =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'string' ? redactSecrets(v.slice(0, 4000)) : v)).slice(0, max)

export function buildJudgeUserPrompt(report: JudgeReportInput): string {
  report = reportForModel(report)
  const original = [
    `Description: ${String(report.description ?? '').slice(0, 4000)}`,
    `User Category: ${String(report.user_category ?? '').slice(0, 128)}`,
    ...(report.source ? [`Source: ${String(report.source).slice(0, 40)}`] : []),
    // D27: who a monitoring event reached (numbers only), so `none` is kept for no one.
    ...(() => {
      const line = monitoringImpactLine({ source: report.source, users: report.sentry_users, events: report.sentry_events })
      return line ? [line] : []
    })(),
    `Console Errors: ${jsonText(report.console_logs ?? [], 500)}`,
    // The 500-character slice above rarely reaches a stack frame; the files are what "a file in the
    // error text supports it" (JUDGE_GRADING_RULES) needs to see.
    ...(() => {
      const files = promptFramePaths({ custom_metadata: { sentryFrames: report.sentry_frames }, console_logs: report.console_logs })
      return files.length ? [`Files in the error's stack (app code first): ${files.join(', ')}`] : []
    })(),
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
    jsonText(report.stage2_analysis ?? {}, 1000),
    '',
    'Reproduction Steps:',
    jsonText(report.reproduction_steps ?? [], 500),
  ].join('\n')

  return `Evaluate this classification.

${untrustedNote(JUDGE_FENCE_TAGS)}

**Original Report:**
${untrustedBlock('bug_report', original, { max: 6000, scrub })}

**LLM Classification (written by Mushi's pipeline from the report above):**
${untrustedBlock('pipeline_output', classification, { max: 4000, scrub })}

Score each dimension 0-1. Be critical of vague components, miscalibrated severity, and non-actionable repro steps.

${JUDGE_GRADING_RULES}

${isEbCode(report.eb_primary) ? BREAKDOWN_ASK : NO_BREAKDOWN_ASK}`
}
