/**
 * FILE: packages/server/supabase/functions/_shared/judge-prompt.ts
 * PURPOSE: The nightly judge's user prompt (judge-batch).
 *
 * The judge reads the stored report, which nothing scrubbed on the way in,
 * and the pipeline's classification of it. Both are fenced: the report is the
 * reporter's text (the SDK key is public), and the classification is a
 * model's words about it. PII and credential shapes are removed first; the
 * judge scores classification quality and needs neither.
 */

import { scrubPii } from './pii-scrubber.ts'
import { reportForModel } from './report-for-model.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { untrustedBlock, untrustedNote } from './untrusted-fence.ts'

/** The report columns judge-batch selects, as the prompt reads them. */
export interface JudgePromptReport {
  description: string | null
  user_category: string | null
  category: string | null
  severity: string | null
  summary: string | null
  component: string | null
  confidence: number | null
  stage2_analysis: unknown
  reproduction_steps: unknown
  console_logs: unknown
}

const scrub = (t: string) => sanitizeForLLM(scrubPii(t)).text

export function buildJudgeUserPrompt(report: JudgePromptReport): string {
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

${untrustedNote(['bug_report', 'pipeline_output'])}

**Original Report:**
${untrustedBlock('bug_report', original, { max: 6000, scrub })}

**LLM Classification (written by Mushi's pipeline from the report above):**
${untrustedBlock('pipeline_output', classification, { max: 4000, scrub })}

Score each dimension 0-1. Be critical of vague components, miscalibrated severity, and non-actionable repro steps.`
}
