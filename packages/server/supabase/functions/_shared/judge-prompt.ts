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
}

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

Score each dimension 0-1. Be critical of vague components, miscalibrated severity, and non-actionable repro steps.`
}
